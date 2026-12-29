"""Prepared Pages archive source. Existing task is not changed by this program."""
import hashlib
import importlib.util
import json
import secrets
import sys
from contextlib import closing
from pathlib import Path
import urllib.request
import urllib.parse

HERE=Path(__file__).resolve().parent
SOURCE=HERE/'archive.py' if HERE.name=='program' else HERE.parent.parent/'color-ledger'/'pc-archive'/'archive.py'
spec=importlib.util.spec_from_file_location('archive',SOURCE)
archive=importlib.util.module_from_spec(spec);spec.loader.exec_module(archive)
SITE = archive.archive_site('COLOR_LEDGER_PAGES_SITE')
if not SITE:
    raise SystemExit('Set COLOR_LEDGER_PAGES_SITE to the HTTPS origin of your Pages deployment.')
PROFILE=archive.APP/'cloudflare-credentials.dpapi'

def credentials():
    value=json.loads(archive.dpapi(PROFILE.read_bytes(),False))
    if value.get('site')!=SITE:raise ValueError('Cloudflare archive host mismatch')
    return value

def prepare():
    archive.APP.mkdir(parents=True,exist_ok=True)
    if not PROFILE.exists():
        value={'site':SITE,'token':secrets.token_urlsafe(48)}
        PROFILE.write_bytes(archive.dpapi(json.dumps(value).encode(),True))
    value=credentials()
    print(json.dumps({'prepared':True,'site':SITE,'sha256':hashlib.sha256(value['token'].encode()).hexdigest()}))

def fetch_page(token,params):
    request=urllib.request.Request(SITE+'/api/archive?'+urllib.parse.urlencode(params),headers={'X-Color-Ledger-Archive-Token':token,'Accept':'application/json','User-Agent':'ColorLedger-PC-Archive/1.0'})
    with urllib.request.build_opener(archive.NoRedirect()).open(request,timeout=20) as response:
        if 'application/json' not in response.headers.get('Content-Type',''):raise RuntimeError('Cloudflare archive sign-in or setup is incomplete')
        body=response.read(512*1024+1)
        if len(body)>512*1024:raise RuntimeError('Oversized archive response')
    return json.loads(body),len(body)

def main():
    if len(sys.argv)!=2 or sys.argv[1] not in ('prepare','sync'):
        raise SystemExit('Use prepare or sync')
    if sys.argv[1]=='prepare':prepare();return
    logger=archive.logging.getLogger('cloudflare-archive');logger.setLevel(archive.logging.INFO)
    logger.addHandler(archive.RotatingFileHandler(archive.ROOT/'archive.log',maxBytes=256000,backupCount=2,encoding='utf-8'))
    with closing(archive.connect()) as db:
        try:
            value=credentials()
            result=archive.pull(db,value['token'],fetch_page,checkpoint_key='checkpoint:'+SITE)
            archive.export(db);archive.backup(db)
            logger.info(json.dumps({'source':SITE,**result}));print(json.dumps(result))
        except Exception as error:
            archive.export(db);logger.error('%s; Cloudflare archive failed; checkpoint preserved',type(error).__name__)
            print('Archive download failed: '+type(error).__name__+'. Existing data was preserved.',file=sys.stderr)
            return 1

if __name__=='__main__':raise SystemExit(main() or 0)
