"""SQLAlchemy database setup."""
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker, DeclarativeBase
from app.config import settings

# Handle SQLite vs PostgreSQL
connect_args = {}
if settings.database_url.startswith("sqlite"):
    connect_args = {"check_same_thread": False}

engine = create_engine(settings.database_url, connect_args=connect_args)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


class Base(DeclarativeBase):
    pass


def get_db():
    """Dependency: yields a database session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _migrate_sqlite_columns():
    """Safely add new columns to existing SQLite tables if missing."""
    if not settings.database_url.startswith("sqlite"):
        return

    document_columns = {
        "category": "VARCHAR(100) DEFAULT 'Official Report'",
        "keywords": "JSON DEFAULT '[]'",
        "confidentiality": "VARCHAR(20) DEFAULT 'INTERNAL'",
        "ocr_applied": "BOOLEAN DEFAULT 0",
    }

    with engine.begin() as conn:
        existing_cols = {
            row[1] for row in conn.execute(text("PRAGMA table_info(documents)")).fetchall()
        }
        for col_name, col_def in document_columns.items():
            if col_name not in existing_cols:
                conn.execute(text(f"ALTER TABLE documents ADD COLUMN {col_name} {col_def}"))

        # Normalize any legacy lowercase enum strings on documents.confidentiality
        conn.execute(
            text(
                "UPDATE documents SET confidentiality = UPPER(confidentiality) "
                "WHERE LOWER(confidentiality) IN ('public', 'internal', 'confidential', 'restricted') "
                "AND confidentiality != UPPER(confidentiality)"
            )
        )


def init_db():
    """Create all tables and apply lightweight column migrations."""
    Base.metadata.create_all(bind=engine)
    _migrate_sqlite_columns()
