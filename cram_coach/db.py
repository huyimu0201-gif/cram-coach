import sqlite3
from pathlib import Path
import tomllib

DEFAULT = Path.home() / ".cram-coach"


def config(data):
    p = Path(data) / "config.toml"
    return tomllib.loads(p.read_text("utf-8-sig")) if p.exists() else {}


def connect(data=DEFAULT):
    data = Path(data).expanduser().resolve()
    data.mkdir(mode=0o700, parents=True, exist_ok=True)
    db = sqlite3.connect(data / "study.sqlite", timeout=30)
    db.row_factory = sqlite3.Row
    db.executescript("""
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS courses(name TEXT PRIMARY KEY, template TEXT DEFAULT 'domain_anchor', exam TEXT, mode TEXT DEFAULT 'closed', weights TEXT DEFAULT '', current INTEGER, step INTEGER DEFAULT 1, intuition TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS files(id INTEGER PRIMARY KEY,course TEXT,root TEXT,path TEXT,hash TEXT,UNIQUE(course,hash));
    CREATE TABLE IF NOT EXISTS text_only(file_id INTEGER PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS pages(id INTEGER PRIMARY KEY,course TEXT,file_id INTEGER,filename TEXT,num INTEGER,title TEXT,body TEXT,ocr INTEGER,anchor TEXT);
    CREATE VIRTUAL TABLE IF NOT EXISTS idx USING fts5(title,anchor,body,tokenize='trigram');
    CREATE TABLE IF NOT EXISTS issues(course TEXT,path TEXT,reason TEXT);
    CREATE TABLE IF NOT EXISTS questions(id INTEGER PRIMARY KEY,course TEXT,page_id INTEGER,stem TEXT,options TEXT DEFAULT '',answer TEXT DEFAULT '',analysis TEXT DEFAULT '',label TEXT DEFAULT '',parent INTEGER,frequency INTEGER DEFAULT 1);
    CREATE TABLE IF NOT EXISTS attempts(id INTEGER PRIMARY KEY,course TEXT,qid INTEGER,response TEXT,score INTEGER,mistake_tag TEXT,feedback TEXT);
    CREATE TABLE IF NOT EXISTS taught(course TEXT,anchor TEXT,PRIMARY KEY(course,anchor));
    CREATE INDEX IF NOT EXISTS docs ON pages(course);
    CREATE INDEX IF NOT EXISTS quiz ON questions(course);
    """)
    if db.execute("PRAGMA user_version").fetchone()[0] < 2:
        with db:
            db.execute("BEGIN IMMEDIATE")
            migrate(db)
    return db


def migrate(db):
    # A second opener may have completed migration while we waited for the lock.
    if db.execute("PRAGMA user_version").fetchone()[0] >= 2:
        return
    additions = {
        "courses": [
            "daily_hours REAL DEFAULT 2",
            "practice_concept INTEGER",
            "practice_queue TEXT DEFAULT '[]'",
        ],
        "attempts": ["uncertain INTEGER DEFAULT 0"],
        "questions": ["concept_id INTEGER"],
    }
    for table, columns in additions.items():
        present = {r[1] for r in db.execute(f"PRAGMA table_info({table})")}
        for column in columns:
            if column.split()[0] not in present:
                db.execute(f"ALTER TABLE {table} ADD COLUMN {column}")
    db.execute("""CREATE TABLE concepts(
      id INTEGER PRIMARY KEY, course TEXT NOT NULL, chapter TEXT NOT NULL, title TEXT NOT NULL,
      stars INTEGER CHECK(stars BETWEEN 1 AND 3), prereqs TEXT DEFAULT '[]',
      assessment INTEGER DEFAULT 0, mastery INTEGER DEFAULT 0,
      active INTEGER DEFAULT 1, origin TEXT DEFAULT 'source')""")
    db.execute("CREATE INDEX topics ON concepts(course,active)")
    db.execute("""CREATE TABLE concept_pages(
      concept_id INTEGER, page_id INTEGER, position INTEGER, PRIMARY KEY(concept_id,page_id))""")
    db.execute("CREATE INDEX by_page ON concept_pages(page_id)")
    db.execute("CREATE INDEX by_question_page ON questions(page_id)")
    db.execute("CREATE INDEX by_attempt ON attempts(course,qid,id)")
    db.execute("""CREATE TABLE concept_notes(
      concept_id INTEGER PRIMARY KEY, card TEXT, note TEXT DEFAULT '')""")
    db.execute("""CREATE TABLE concept_messages(
      id INTEGER PRIMARY KEY, concept_id INTEGER, role TEXT, content TEXT)""")
    db.execute("CREATE INDEX conversations ON concept_messages(concept_id,id)")
    db.execute("PRAGMA user_version=2")
