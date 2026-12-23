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
    return db
