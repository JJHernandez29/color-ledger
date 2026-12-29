"""Color Ledger local archive. Standard library only; no listening ports."""
import argparse
import csv
import ctypes
import hashlib
import html
import io
import json
import getpass
import logging
from logging.handlers import RotatingFileHandler
import math
import os
from pathlib import Path
import re
import sqlite3
import sys
from contextlib import closing
from datetime import datetime, timedelta, timezone
import urllib.request
import urllib.parse

def archive_site(variable):
    origin = os.environ.get(variable, '').strip().rstrip('/')
    if origin and not re.fullmatch(r'https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?', origin):
        raise ValueError(f'{variable} must be an HTTPS origin without a path')
    return origin

SITE = archive_site('COLOR_LEDGER_SITE')

def documents_folder():
    if os.name == 'nt':
        folder=ctypes.create_unicode_buffer(32768)
        if ctypes.windll.shell32.SHGetFolderPathW(None,5,None,0,folder)==0:
            return Path(folder.value)
    return Path.home()/'Documents'

ROOT = documents_folder() / 'Color Ledger' / 'Archive'
if Path(__file__).parent.name == 'program':
    ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / 'program'
KINDS = ['Color', 'Developer', 'Bleach', 'Other']
KEY = re.compile(r'^daily/([a-f0-9]{64})/([a-f0-9-]{36})/(\d{4}-\d{2}-\d{2})\.json$', re.I)
UTC = timezone.utc

def now():
    return datetime.now(UTC).isoformat(timespec='milliseconds').replace('+00:00', 'Z')

def timestamp(value):
    if not isinstance(value, str) or len(value)>50:
        raise ValueError('Invalid timestamp')
    result=datetime.fromisoformat(value.replace('Z', '+00:00'))
    if result.tzinfo is None:
        raise ValueError('Timestamp must include a timezone')
    return result

class Blob(ctypes.Structure):
    _fields_ = [('length', ctypes.c_uint32), ('data', ctypes.POINTER(ctypes.c_ubyte))]

def dpapi(data, protect):
    if os.name != 'nt':
        raise RuntimeError('Windows DPAPI is required for stored credentials')
    buffer = ctypes.create_string_buffer(data)
    source = Blob(len(data), ctypes.cast(buffer,ctypes.POINTER(ctypes.c_ubyte)))
    output = Blob()
    crypt = ctypes.WinDLL('crypt32',use_last_error=True)
    kernel = ctypes.WinDLL('kernel32',use_last_error=True)
    kernel.LocalFree.argtypes=[ctypes.c_void_p]
    kernel.LocalFree.restype=ctypes.c_void_p
    if protect:
        function=crypt.CryptProtectData
        function.argtypes=[ctypes.POINTER(Blob),ctypes.c_wchar_p,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_uint32,ctypes.POINTER(Blob)]
        okay=function(ctypes.byref(source),'Color Ledger archive',None,None,None,1,ctypes.byref(output))
    else:
        function=crypt.CryptUnprotectData
        function.argtypes=[ctypes.POINTER(Blob),ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_uint32,ctypes.POINTER(Blob)]
        okay=function(ctypes.byref(source),None,None,None,None,1,ctypes.byref(output))
    if not okay:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(output.data,output.length)
    finally:
        kernel.LocalFree(output.data)

def configure():
    if not SITE:
        raise ValueError('Set COLOR_LEDGER_SITE before saving credentials')
    APP.mkdir(parents=True,exist_ok=True)
    # Called via non-echoing stdin; never print or log the credential.
    print('Ready for archive credential JSON on stdin (input is hidden).',flush=True)
    line=getpass.getpass('') if sys.stdin.isatty() else sys.stdin.readline()
    data=json.loads(line)
    token=data['token']
    if not isinstance(token,str) or len(token)<20 or len(token)>10000:
        raise ValueError('Invalid service credential')
    encrypted=dpapi(json.dumps({'site':SITE,'token':token}).encode(),True)
    target=APP/'credentials.dpapi'
    temp=target.with_suffix('.tmp');temp.write_bytes(encrypted);temp.replace(target)
    print(json.dumps({'configured':True,'token_sha256':hashlib.sha256(token.encode()).hexdigest()}))

def connect(root=ROOT):
    root=Path(root);root.mkdir(parents=True,exist_ok=True)
    db=sqlite3.connect(root/'color-ledger.sqlite3',timeout=10)
    db.row_factory=sqlite3.Row
    db.execute('PRAGMA foreign_keys=ON')
    # One brief writer, offline report readers: DELETE journal keeps a portable single main file.
    db.execute('PRAGMA journal_mode=DELETE')
    db.executescript('''
      CREATE TABLE IF NOT EXISTS reports (
        cloud_key TEXT PRIMARY KEY, owner_hash TEXT NOT NULL, installation TEXT NOT NULL,
        day TEXT NOT NULL, received_at TEXT NOT NULL, uploaded_at TEXT NOT NULL,
        app_version TEXT NOT NULL, calculations INTEGER NOT NULL, material_cost REAL NOT NULL,
        product_count INTEGER NOT NULL, payload_hash TEXT NOT NULL, report_json TEXT NOT NULL,
        archived_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS reports_device_date ON reports(owner_hash, installation, day DESC);
      CREATE TABLE IF NOT EXISTS category_usage (
        cloud_key TEXT NOT NULL REFERENCES reports(cloud_key) ON DELETE CASCADE,
        kind TEXT NOT NULL, lines INTEGER NOT NULL, cost REAL NOT NULL, grams REAL NOT NULL,
        milliliters REAL NOT NULL, PRIMARY KEY(cloud_key,kind));
      CREATE TABLE IF NOT EXISTS sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sync_runs (
        id INTEGER PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT NOT NULL,
        status TEXT NOT NULL, pages INTEGER NOT NULL, reports_changed INTEGER NOT NULL,
        response_bytes INTEGER NOT NULL, message TEXT NOT NULL);
      CREATE VIEW IF NOT EXISTS latest_device_reports AS
        SELECT r.* FROM reports r WHERE r.day=(SELECT MAX(x.day) FROM reports x
          WHERE x.owner_hash=r.owner_hash AND x.installation=r.installation);
    ''')
    db.commit()
    return db

def validate_item(item):
    match=KEY.fullmatch(item.get('key',''))
    report=item.get('report')
    if not match or not isinstance(report,dict) or report.get('version')!=1:
        raise ValueError('Invalid archive report')
    if report.get('installation')!=match[2] or report.get('day')!=match[3]:
        raise ValueError('Report identity does not match object key')
    datetime.strptime(report['day'],'%Y-%m-%d')
    timestamp(item.get('receivedAt'));timestamp(item.get('uploadedAt'))
    expected={'version','appVersion','installation','day','periodDays','calculations','materialCost','productCount','usage','interactions'}
    if set(report)!=expected or report['periodDays']!=30 or not isinstance(report['appVersion'],str) or len(report['appVersion'])>30:
        raise ValueError('Unsupported report schema')
    def numeric(value, integer=False):
        if type(value) not in (int,float) or not math.isfinite(value) or not 0<=value<=1e12 or (integer and type(value) is not int):
            raise ValueError('Invalid report number')
    for key in ('calculations','productCount'):numeric(report[key],True)
    numeric(report['materialCost'])
    if not isinstance(report['usage'],list) or len(report['usage'])!=4:
        raise ValueError('Invalid category list')
    for index,category in enumerate(report['usage']):
        if set(category)!={'kind','lines','cost','grams','milliliters'} or category['kind']!=KINDS[index]:
            raise ValueError('Invalid category')
        for key in ('lines','cost','grams','milliliters'):numeric(category[key],key=='lines')
    if not isinstance(report['interactions'],dict) or set(report['interactions'])!={'productsAdded','productsEdited','productsDeleted','rowsAdded','rowsRemoved'}:
        raise ValueError('Invalid interaction counters')
    for value in report['interactions'].values():numeric(value,True)
    payload=json.dumps(report,sort_keys=True,separators=(',',':'),ensure_ascii=False)
    if len(payload.encode())>4096:raise ValueError('Oversized report')
    return match,report,payload

def ingest(db,item):
    match,report,payload=validate_item(item)
    digest=hashlib.sha256(payload.encode()).hexdigest()
    old=db.execute('SELECT payload_hash,received_at FROM reports WHERE cloud_key=?',(item['key'],)).fetchone()
    if old and timestamp(old['received_at'])>timestamp(item['receivedAt']):return False
    if old and old['payload_hash']==digest:return False
    db.execute('''INSERT INTO reports VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(cloud_key) DO UPDATE SET received_at=excluded.received_at,uploaded_at=excluded.uploaded_at,
      app_version=excluded.app_version,calculations=excluded.calculations,material_cost=excluded.material_cost,
      product_count=excluded.product_count,payload_hash=excluded.payload_hash,report_json=excluded.report_json,archived_at=excluded.archived_at''',
      (item['key'],match[1],match[2],match[3],item['receivedAt'],item['uploadedAt'],report['appVersion'],report['calculations'],report['materialCost'],report['productCount'],digest,payload,now()))
    db.execute('DELETE FROM category_usage WHERE cloud_key=?',(item['key'],))
    db.executemany('INSERT INTO category_usage VALUES (?,?,?,?,?,?)',[(item['key'],c['kind'],c['lines'],c['cost'],c['grams'],c['milliliters']) for c in report['usage']])
    return True

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        raise RuntimeError('Archive sign-in redirected. Refresh archive credentials; checkpoint unchanged.')

def fetch_page(token,params):
    request=urllib.request.Request(SITE+'/api/archive?'+urllib.parse.urlencode(params),headers={
      'OAI-Sites-Authorization':'Bearer '+token,'X-Color-Ledger-Archive-Token':token,'Accept':'application/json'})
    with urllib.request.build_opener(NoRedirect()).open(request,timeout=20) as response:
        if 'application/json' not in response.headers.get('Content-Type',''):
            raise RuntimeError('Server did not return an archive page')
        body=response.read(512*1024+1)
        if len(body)>512*1024:raise RuntimeError('Archive response too large')
    return json.loads(body),len(body)

def pull(db,token,fetcher=fetch_page,checkpoint_key='checkpoint'):
    started=now();row=db.execute('SELECT value FROM sync_state WHERE key=?',(checkpoint_key,)).fetchone()
    # Overlap handles uploads at boundaries and retries without losing modified same-day objects.
    after=(timestamp(row[0])-timedelta(minutes=2)).isoformat().replace('+00:00','Z') if row else '1970-01-01T00:00:00.000Z'
    params={'after':after};pages=changed=received=0;seen=set();through=None
    try:
        for _ in range(1000):
            page,size=fetcher(token,params);pages+=1;received+=size
            if page.get('version')!=1 or not isinstance(page.get('reports'),list) or len(page['reports'])>100:
                raise ValueError('Invalid archive page')
            page_through=page.get('through');timestamp(page_through)
            if through is not None and page_through!=through:raise ValueError('Archive window changed during download')
            through=page_through
            # Commit each page; a later failure leaves the checkpoint unchanged, making retry safe.
            with db:
                for item in page['reports']:changed+=ingest(db,item)
            cursor=page.get('cursor')
            if cursor is None:break
            if not isinstance(cursor,str) or not cursor or len(cursor)>4096 or cursor in seen:raise ValueError('Invalid archive cursor')
            seen.add(cursor);params={'after':after,'through':through,'cursor':cursor}
        else:raise RuntimeError('Archive exceeded the bounded page limit')
        with db:
            db.execute('INSERT INTO sync_state VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',(checkpoint_key,through))
            db.execute('INSERT INTO sync_runs(started_at,finished_at,status,pages,reports_changed,response_bytes,message) VALUES (?,?,?,?,?,?,?)',(started,now(),'success',pages,changed,received,'Completed'))
        return {'status':'success','pages':pages,'reports_changed':changed,'response_bytes':received,'checkpoint':through}
    except Exception as error:
        with db:
            db.execute('INSERT INTO sync_runs(started_at,finished_at,status,pages,reports_changed,response_bytes,message) VALUES (?,?,?,?,?,?,?)',(started,now(),'failed',pages,changed,received,type(error).__name__+'; checkpoint preserved'))
        raise

def atomic_text(path,content):
    temp=path.with_suffix(path.suffix+'.tmp');temp.write_text(content,encoding='utf-8');temp.replace(path)

def export(db,root=ROOT):
    root=Path(root);root.mkdir(parents=True,exist_ok=True)
    columns=['installation','day','received_at','app_version','calculations','material_cost','product_count']
    out=io.StringIO(newline='');writer=csv.writer(out);writer.writerow(columns)
    for row in db.execute('SELECT '+','.join(columns)+' FROM reports ORDER BY day DESC,installation'):
        writer.writerow(list(row))
    atomic_text(root/'reports.csv',out.getvalue())
    latest=list(db.execute('SELECT * FROM latest_device_reports ORDER BY day DESC'))
    recent=list(db.execute('SELECT * FROM reports ORDER BY day DESC,received_at DESC LIMIT 200'))
    count=db.execute('SELECT COUNT(*) FROM reports').fetchone()[0]
    last=db.execute('SELECT * FROM sync_runs ORDER BY id DESC LIMIT 1').fetchone()
    esc=lambda value:html.escape(str(value))
    rows=''.join(f'<tr><td>{esc(r["day"])}</td><td>{esc(r["installation"][:8])}</td><td>{r["calculations"]}</td><td>${r["material_cost"]:,.2f}</td><td>{r["product_count"]}</td></tr>' for r in recent)
    latest_rows=''.join(f'<tr><td>{esc(r["installation"][:8])}</td><td>{esc(r["day"])}</td><td>{r["calculations"]}</td><td>${r["material_cost"]:,.2f}</td></tr>' for r in latest)
    status=esc(last['status']+' · '+last['finished_at']) if last else 'No server download has completed yet.'
    page=f'''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Color Ledger · PC Archive</title>
      <style>body{{font:16px system-ui;background:#f7f4ef;color:#29272b;max-width:1000px;margin:40px auto;padding:0 24px}}h1,h2{{font-family:Georgia,serif;font-weight:400}}h1{{font-size:40px}}section{{background:#fffefa;border:1px solid #e6e0d9;border-radius:16px;padding:24px;margin:24px 0;overflow:auto}}table{{width:100%;border-collapse:collapse}}th,td{{text-align:left;padding:12px;border-bottom:1px solid #e6e0d9}}small,p{{line-height:1.6}}a{{color:#654a63}}.count{{font:48px Georgia}}</style>
      <h1>Color Ledger · PC Archive</h1><p>Local, searchable storage of daily improvement summaries.</p><section><div class="count">{count}</div><p>stored daily reports · {len(latest)} devices<br>Last archive attempt: {status}</p><a href="reports.csv">Open CSV export</a> · <a href="color-ledger.sqlite3">SQLite database</a></section>
      <section><h2>Latest report per device</h2><p>Each report covers an overlapping 30-day period. Do not add reports across days to calculate lifetime totals.</p><table><tr><th>Device</th><th>Report date</th><th>Calculations / 30 days</th><th>Materials / 30 days</th></tr>{latest_rows or '<tr><td colspan="4">No real device reports downloaded yet.</td></tr>'}</table></section>
      <section><h2>Daily snapshots · latest 200</h2><table><tr><th>Date</th><th>Device</th><th>Calculations</th><th>Materials</th><th>Products</th></tr>{rows}</table></section>
      <p>Generated {esc(now())}. To refresh, run Sync Now. CSV contains all stored daily snapshots. Client names and formulas were never uploaded.</p></html>'''
    atomic_text(root/'index.html',page)

def backup(db,root=ROOT):
    folder=Path(root)/'backups';folder.mkdir(exist_ok=True)
    target=folder/('archive-'+datetime.now().strftime('%Y-%m-%d')+'.sqlite3')
    if not target.exists():
        with closing(sqlite3.connect(target)) as copy:db.backup(copy)
    # Keep 14 daily recovery snapshots, all within this app-owned backup folder.
    for path in sorted(folder.glob('archive-????-??-??.sqlite3'),reverse=True)[14:]:path.unlink()

def main():
    parser=argparse.ArgumentParser();parser.add_argument('command',choices=['configure','init','sync','export','status'])
    args=parser.parse_args()
    if args.command=='configure':configure();return 0
    ROOT.mkdir(parents=True,exist_ok=True)
    logger=logging.getLogger('archive');logger.setLevel(logging.INFO)
    handler=RotatingFileHandler(ROOT/'archive.log',maxBytes=256000,backupCount=2,encoding='utf-8');logger.addHandler(handler)
    with closing(connect()) as db:
        try:
            if args.command=='sync':
                credentials=json.loads(dpapi((APP/'credentials.dpapi').read_bytes(),False))
                if not SITE or credentials.get('site')!=SITE:raise ValueError('Credential Site mismatch')
                result=pull(db,credentials['token']);export(db);backup(db)
                logger.info(json.dumps(result));print(json.dumps(result))
            elif args.command in ('init','export'):export(db);print('Archive ready: '+str(ROOT))
            else:
                print(json.dumps({'reports':db.execute('SELECT COUNT(*) FROM reports').fetchone()[0], 'database':str(ROOT/'color-ledger.sqlite3'),'integrity':db.execute('PRAGMA quick_check').fetchone()[0]}))
        except Exception as error:
            # Log error type/status only: no request headers, token, or arbitrary response text.
            logger.error('%s; operation failed; checkpoint unchanged',type(error).__name__)
            export(db)
            print('Archive operation failed: '+type(error).__name__+'. See archive.log. Existing records were preserved.',file=sys.stderr)
            return 1
    return 0

if __name__=='__main__':
    raise SystemExit(main())
