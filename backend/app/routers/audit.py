"""Audit trail router (Admin-only viewer & CSV/JSON export)."""
import csv
import json
from datetime import datetime
from io import StringIO
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import String, cast, or_
from sqlalchemy.orm import Session

from app.database import get_db
from app.middleware.audit import get_client_ip, log_action
from app.middleware.auth import require_role
from app.models.models import AuditLog, User, UserRole
from app.schemas import AuditLogListResponse, AuditLogOut, AuditLogSummary

router = APIRouter(tags=["Audit Logs"])


def _parse_date_bound(value: Optional[str], end_of_day: bool = False) -> Optional[datetime]:
    """Parse YYYY-MM-DD or ISO datetime strings cleanly."""
    if not value or not value.strip():
        return None
    raw = value.strip()
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is not None:
            dt = dt.replace(tzinfo=None)
        if end_of_day and len(raw) == 10:
            dt = dt.replace(hour=23, minute=59, second=59, microsecond=999999)
        return dt
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid date format '{raw}'. Expected YYYY-MM-DD or ISO-8601 timestamp.",
        )


def _build_audit_query(
    db: Session,
    user_id: Optional[str] = None,
    action: Optional[str] = None,
    resource_type: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    search: Optional[str] = None,
):
    """Build filtered query joining AuditLog with User."""
    query = db.query(AuditLog, User).outerjoin(User, AuditLog.user_id == User.id)

    if user_id and user_id.strip() and user_id.strip().lower() not in ("all", "undefined"):
        query = query.filter(AuditLog.user_id == user_id.strip())

    if action and action.strip() and action.strip().lower() not in ("all", "undefined"):
        query = query.filter(AuditLog.action == action.strip().upper())

    if resource_type and resource_type.strip() and resource_type.strip().lower() not in ("all", "undefined"):
        query = query.filter(AuditLog.resource_type == resource_type.strip().lower())

    start_dt = _parse_date_bound(start_date, end_of_day=False)
    if start_dt:
        query = query.filter(AuditLog.timestamp >= start_dt)

    end_dt = _parse_date_bound(end_date, end_of_day=True)
    if end_dt:
        query = query.filter(AuditLog.timestamp <= end_dt)

    if search and search.strip():
        term = f"%{search.strip()}%"
        query = query.filter(
            or_(
                User.username.ilike(term),
                User.full_name.ilike(term),
                AuditLog.action.ilike(term),
                AuditLog.resource_type.ilike(term),
                AuditLog.resource_id.ilike(term),
                AuditLog.ip_address.ilike(term),
                cast(AuditLog.details, String).ilike(term),
            )
        )

    return query.order_by(AuditLog.timestamp.desc())


def _serialize_row(log: AuditLog, user: Optional[User]) -> AuditLogOut:
    role_val = None
    if user and user.role is not None:
        role_val = user.role.value if hasattr(user.role, "value") else str(user.role)
    return AuditLogOut(
        id=log.id,
        user_id=log.user_id,
        username=user.username if user else None,
        user_full_name=user.full_name if user else None,
        user_role=role_val,
        action=log.action,
        resource_type=log.resource_type,
        resource_id=log.resource_id,
        details=log.details if isinstance(log.details, dict) else {},
        ip_address=log.ip_address,
        timestamp=log.timestamp,
    )


@router.get("/audit-logs", response_model=AuditLogListResponse)
async def list_audit_logs(
    user_id: Optional[str] = Query(None, description="Filter by user UUID"),
    action: Optional[str] = Query(None, description="Filter by action code (e.g., LOGIN, UPLOAD, CHAT, EVALUATE)"),
    resource_type: Optional[str] = Query(None, description="Filter by resource type (e.g., document, meeting, auth)"),
    start_date: Optional[str] = Query(None, description="Filter from date (YYYY-MM-DD or ISO-8601)"),
    end_date: Optional[str] = Query(None, description="Filter until date (YYYY-MM-DD or ISO-8601)"),
    search: Optional[str] = Query(None, description="Free-text search across user, action, resource, IP, details"),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    admin_user: User = Depends(require_role(UserRole.ADMIN)),
):
    """Admin-only endpoint to inspect filterable system & governance audit trails."""
    base_query = _build_audit_query(
        db=db,
        user_id=user_id,
        action=action,
        resource_type=resource_type,
        start_date=start_date,
        end_date=end_date,
        search=search,
    )

    all_matching = base_query.all()
    total = len(all_matching)
    page_rows = all_matching[offset : offset + limit]

    denied_count = sum(1 for log, _ in all_matching if log.action == "ACCESS_DENIED")
    rag_count = sum(1 for log, _ in all_matching if log.action in ("CHAT", "GLOBAL_CHAT", "EVALUATE"))
    unique_users = len({log.user_id for log, _ in all_matching if log.user_id})

    actions_rows = db.query(AuditLog.action).distinct().all()
    resource_rows = db.query(AuditLog.resource_type).distinct().all()

    return AuditLogListResponse(
        total=total,
        limit=limit,
        offset=offset,
        logs=[_serialize_row(log, user) for log, user in page_rows],
        summary=AuditLogSummary(
            total_events=total,
            access_denied_count=denied_count,
            rag_query_count=rag_count,
            unique_users_count=unique_users,
        ),
        available_actions=sorted([r[0] for r in actions_rows if r[0]]),
        available_resource_types=sorted([r[0] for r in resource_rows if r[0]]),
    )


@router.get("/audit-logs/export")
async def export_audit_logs(
    http_request: Request,
    format: str = Query("csv", description="Export format: csv or json"),
    user_id: Optional[str] = Query(None),
    action: Optional[str] = Query(None),
    resource_type: Optional[str] = Query(None),
    start_date: Optional[str] = Query(None),
    end_date: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    admin_user: User = Depends(require_role(UserRole.ADMIN)),
):
    """Admin-only endpoint to export filtered audit trail as CSV or JSON."""
    fmt = (format or "csv").strip().lower()
    if fmt not in ("csv", "json"):
        raise HTTPException(status_code=400, detail="Unsupported export format. Use 'csv' or 'json'.")

    rows = _build_audit_query(
        db=db,
        user_id=user_id,
        action=action,
        resource_type=resource_type,
        start_date=start_date,
        end_date=end_date,
        search=search,
    ).all()

    serialized = [_serialize_row(log, user) for log, user in rows]
    stamp = datetime.utcnow().strftime("%Y%m%d_%H%M%S")

    log_action(
        db,
        admin_user.id,
        "EXPORT",
        "audit_log",
        None,
        {
            "format": fmt,
            "exported_count": len(serialized),
            "filters": {
                "user_id": user_id,
                "action": action,
                "resource_type": resource_type,
                "start_date": start_date,
                "end_date": end_date,
                "search": search,
            },
        },
        ip_address=get_client_ip(http_request),
    )

    if fmt == "json":
        payload = json.dumps(
            {
                "exported_at": datetime.utcnow().isoformat() + "Z",
                "exported_by": admin_user.username,
                "total": len(serialized),
                "logs": [item.model_dump(mode="json") for item in serialized],
            },
            indent=2,
            default=str,
        )
        return StreamingResponse(
            iter([payload]),
            media_type="application/json",
            headers={"Content-Disposition": f'attachment; filename="civiclens_audit_logs_{stamp}.json"'},
        )

    buf = StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "Timestamp (UTC)",
        "Log ID",
        "Username",
        "Full Name",
        "Role",
        "Action",
        "Resource Type",
        "Resource ID",
        "IP Address",
        "Details",
    ])
    for item in serialized:
        writer.writerow([
            item.timestamp.isoformat() + "Z",
            item.id,
            item.username or "system",
            item.user_full_name or "",
            item.user_role or "",
            item.action,
            item.resource_type,
            item.resource_id or "",
            item.ip_address or "",
            json.dumps(item.details, ensure_ascii=False),
        ])

    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="civiclens_audit_logs_{stamp}.csv"'},
    )
