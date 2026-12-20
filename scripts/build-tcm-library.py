"""Build a private, read-only-at-runtime document index. Never extract or execute an entry."""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import sqlite3
import stat
import sys
import tempfile
import unicodedata
import zipfile
from html.parser import HTMLParser


def sha(blob):
    return hashlib.sha256(blob).hexdigest()


class VisibleText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.lines = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style', 'template'):
            self.hidden += 1

    def handle_endtag(self, tag):
        if tag in ('script', 'style', 'template'):
            self.hidden = max(0, self.hidden - 1)

    def handle_data(self, data):
        if not self.hidden:
            self.lines.append(data)


def tokens(text):
    words = re.findall(r'[\u3400-\u9fff]+|[a-z0-9]+', unicodedata.normalize('NFKC', text).lower())
    return ' '.join(t for word in words for t in
                    ([word] if word.isascii() else [word[i:i + 2] for i in range(len(word) - 1)]))


def chunks(text):
    # Short sections keep page references precise. Continuations overlap on long lines.
    part, start, heading = [], 1, ''
    for number, line in enumerate(text.splitlines(), 1):
        next_title = re.match(r'^#{1,6}\s+(.+)', line)
        if part and (next_title or len(line) + sum(map(len, part)) > 520):
            yield start, number - 1, heading, '\n'.join(part)
            part = []
        if next_title:
            heading = next_title[1][:95]
        while len(line) > 520:
            yield number, number, heading, line[:520]
            line = line[460:]
        if not part:
            start = number
        part.append(line)
    if part:
        yield start, number, heading, '\n'.join(part)


def extract(db, archive, book_hash):
    db.executescript("""
        CREATE TABLE meta(name TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE files(id INTEGER PRIMARY KEY, path TEXT UNIQUE, category TEXT, sha TEXT, raw BLOB);
        CREATE TABLE passages(id INTEGER PRIMARY KEY, sha TEXT UNIQUE, body TEXT);
        CREATE TABLE locations(pid INTEGER, fid INTEGER, start INTEGER, end INTEGER, heading TEXT);
        CREATE INDEX source_page ON locations(pid,fid);
        CREATE INDEX file_page ON locations(fid,start);
        CREATE VIRTUAL TABLE search USING fts5(terms,content='',detail=none);
    """)
    seen, passages, count = set(), {}, 0
    with zipfile.ZipFile(archive) as z:
        entries = z.infolist()
        if len(entries) > 1500 or sum(f.file_size for f in entries) > 100_000_000:
            raise ValueError('TCM_ARCHIVE_SIZE')
        for entry in entries:
            name = unicodedata.normalize('NFC', entry.filename.replace('\\', '/'))
            path = PurePosixPath(name)
            if (not path.parts or path.is_absolute() or '..' in path.parts or ':' in name or
                    stat.S_ISLNK(entry.external_attr >> 16) or any(ord(s) < 32 for s in name)):
                raise ValueError('TCM_INVALID_NAME')
            if entry.is_dir() or name.endswith('/') or (entry.file_size == 0 and not path.suffix):
                continue
            if str(path).casefold() in seen or entry.file_size > 16_000_000:
                raise ValueError('TCM_INVALID_ENTRY')
            seen.add(str(path).casefold())
            raw = z.read(entry)
            ext = path.suffix.lower()
            if ext in ('.md', '.txt', '.html'):
                text = raw.decode('utf-8-sig')
                category = '原始讲义' if '/raw/' in name else '专题' if '/modules/' in name else (
                    '医案' if 'cases' in name else '原书' if '/books/' in name else '附录')
                if ext == '.html':
                    parser = VisibleText()
                    parser.feed(text)
                    text = '\n'.join(parser.lines)
            elif ext in ('.png', '.jpg', '.jpeg'):
                category = '图像'
                text = path.name
                if book_hash == '2be3c1d93db9579410361317678fe629798c69ec53fd11cb15c1af9bfa0d165a':
                    text += ' 太阳 阳明 少阳 太阴 少阴 厥阴 正气 方位示意图' if '/books/' in name else '封面 阴阳 八卦'
            else:
                category, text = '元数据', ''
            fid = db.execute('INSERT INTO files(path,category,sha,raw) VALUES(?,?,?,?)',
                             (str(path), category, sha(raw), raw)).lastrowid
            for start, end, heading, body in chunks(text):
                if not body.strip():
                    continue
                key = sha(body.encode())
                if key not in passages:
                    pid = db.execute('INSERT INTO passages(sha,body) VALUES(?,?)', (key, body)).lastrowid
                    db.execute('INSERT INTO search(rowid,terms) VALUES(?,?)', (pid, tokens(body)))
                    passages[key] = pid
                db.execute('INSERT INTO locations VALUES(?,?,?,?,?)', (passages[key], fid, start, end, heading))
                count += 1
    if not passages:
        raise ValueError('TCM_NO_TEXT')
    db.execute("INSERT INTO search(search) VALUES('optimize')")
    db.execute("INSERT INTO search(search) VALUES('integrity-check')")
    summary = dict(format=1, archive=book_hash, files=len(seen), locations=count, passages=len(passages),
                   categories=dict(db.execute('SELECT category,count(*) FROM files GROUP BY category')))
    db.execute('INSERT INTO meta VALUES(?,?)', ('summary', json.dumps(summary)))
    db.commit()
    assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    return summary


def build(archive, output):
    if output.exists():
        raise FileExistsError('TCM_OUTPUT_EXISTS')
    output.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=output.parent)
    os.close(fd)
    try:
        db = sqlite3.connect(temp)
        try:
            with archive.open('rb') as source:
                checksum = hashlib.sha256()
                for block in iter(lambda: source.read(1024 * 1024), b''):
                    checksum.update(block)
                result = extract(db, source, checksum.hexdigest())
        finally:
            db.close()
        os.link(temp, output)
        print(json.dumps(result, ensure_ascii=False))
    finally:
        Path(temp).unlink(missing_ok=True)


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit('Usage: python3 scripts/build-tcm-library.py archive.zip new-library.sqlite')
    build(Path(sys.argv[1]), Path(sys.argv[2]))
