"""JWT authentication and RBAC utilities."""
from datetime import datetime, timedelta
from typing import Optional
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from jose import JWTError, jwt
from passlib.context import CryptContext
from sqlalchemy.orm import Session
from app.config import settings
from app.database import get_db
from app.models.models import User, UserRole
import warnings
warnings.filterwarnings("ignore", category=DeprecationWarning)

# Password hashing
pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")

# Bearer token scheme
security = HTTPBearer()


def hash_password(password: str) -> str:
    return pwd_context.hash(password[:72])


def verify_password(plain_password: str, hashed_password: str) -> bool:
    return pwd_context.verify(plain_password[:72], hashed_password)


def create_access_token(data: dict, expires_delta: Optional[timedelta] = None) -> str:
    to_encode = data.copy()
    expire = datetime.utcnow() + (expires_delta or timedelta(minutes=settings.jwt_expiry_minutes))
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, settings.jwt_secret_key, algorithm=settings.jwt_algorithm)


def decode_token(token: str) -> dict:
    try:
        payload = jwt.decode(token, settings.jwt_secret_key, algorithms=[settings.jwt_algorithm])
        return payload
    except JWTError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired token"
        )


async def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(security),
    db: Session = Depends(get_db)
) -> User:
    """Dependency: extract and validate current user from JWT."""
    payload = decode_token(credentials.credentials)
    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(status_code=401, detail="Invalid token payload")

    user = db.query(User).filter(User.id == user_id).first()
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="User not found or inactive")
    return user


def require_role(*allowed_roles: UserRole):
    """Dependency factory: restrict endpoint to specific roles."""
    async def role_checker(current_user: User = Depends(get_current_user)):
        if current_user.role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Role '{current_user.role.value}' not authorized. Required: {[r.value for r in allowed_roles]}"
            )
        return current_user
    return role_checker


async def require_government_staff(current_user: User = Depends(get_current_user)) -> User:
    """Block public CITIZEN accounts from accessing internal government APIs."""
    role_val = current_user.role.value if hasattr(current_user.role, "value") else str(current_user.role)
    if role_val.lower() == UserRole.CITIZEN.value:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: Citizen accounts cannot access confidential government modules."
        )
    return current_user


# ── Confidentiality RBAC Matrix ──

ROLE_CLEARANCE_LEVELS = {
    UserRole.ADMIN: ["public", "internal", "confidential", "restricted"],
    UserRole.DEPT_HEAD: ["public", "internal", "confidential", "restricted"],
    UserRole.LEADER: ["public", "internal", "confidential"],
    UserRole.SECRETARY: ["public", "internal"],
    UserRole.CITIZEN: [],
}


def get_allowed_confidentiality_levels(role: UserRole) -> list[str]:
    """Return confidentiality tiers accessible to a given user role."""
    if isinstance(role, str):
        try:
            role = UserRole(role.lower())
        except ValueError:
            return []
    return ROLE_CLEARANCE_LEVELS.get(role, [])


def has_confidentiality_clearance(user: User, doc_confidentiality) -> bool:
    """Check whether the user's role grants access to the given confidentiality tier."""
    tier = doc_confidentiality.value if hasattr(doc_confidentiality, "value") else str(doc_confidentiality or "internal")
    return tier.lower() in get_allowed_confidentiality_levels(user.role)


def ensure_document_clearance(user: User, doc) -> None:
    """Raise 403 Forbidden if user lacks clearance for the document's confidentiality tier."""
    if not has_confidentiality_clearance(user, getattr(doc, "confidentiality", "internal")):
        tier = doc.confidentiality.value if hasattr(doc.confidentiality, "value") else str(doc.confidentiality)
        role_val = user.role.value if hasattr(user.role, "value") else str(user.role)
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Access denied: '{tier.upper()}' confidentiality requires higher clearance than role '{role_val}'."
        )
