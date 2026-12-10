"""Audit logging middleware."""
from datetime import datetime, timedelta
from typing import Optional
from fastapi import Request
from sqlalchemy.orm import Session
from app.models.models import AuditLog


def get_client_ip(request: Optional[Request]) -> Optional[str]:
    """Extract best-effort client IP address from FastAPI Request."""
    if not request:
        return None
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()[:50]
    if request.client and request.client.host:
        return str(request.client.host)[:50]
    return None


def log_action(
    db: Session,
    user_id: Optional[str],
    action: str,
    resource_type: str,
    resource_id: str = None,
    details: dict = None,
    ip_address: str = None,
    dedup_seconds: int = 0,
):
    """Record an audit log entry, optionally deduplicating rapid identical polls."""
    if dedup_seconds > 0:
        cutoff = datetime.utcnow() - timedelta(seconds=dedup_seconds)
        recent = (
            db.query(AuditLog)
            .filter(
                AuditLog.user_id == user_id,
                AuditLog.action == action,
                AuditLog.resource_type == resource_type,
                AuditLog.resource_id == resource_id,
                AuditLog.timestamp >= cutoff,
            )
            .first()
        )
        if recent:
            return recent

    entry = AuditLog(
        user_id=user_id,
        action=action,
        resource_type=resource_type,
        resource_id=resource_id,
        details=details or {},
        ip_address=ip_address,
        timestamp=datetime.utcnow(),
    )
    db.add(entry)
    db.commit()
    return entry
