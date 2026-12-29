import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from contextlib import closing

spec=importlib.util.spec_from_file_location('archive',Path(__file__).with_name('archive.py'))
archive=importlib.util.module_from_spec(spec);spec.loader.exec_module(archive)

def item(day='2026-11-05',cost=9.45,received='2026-11-06T03:00:00.000Z'):
    report={'version':1,'appVersion':'1.1.0','installation':'12345678-1234-1234-1234-123456789abc','day':day,
      'periodDays':30,'calculations':1,'materialCost':cost,'productCount':2,
      'usage':[{'kind':kind,'lines':1 if i==0 else 0,'cost':cost if i==0 else 0,'grams':42.5243 if i==0 else 0,'milliliters':0} for i,kind in enumerate(archive.KINDS)],
      'interactions':dict.fromkeys(['productsAdded','productsEdited','productsDeleted','rowsAdded','rowsRemoved'],0)}
    return {'key':'daily/'+'a'*64+'/'+report['installation']+'/'+day+'.json','report':report,'receivedAt':received,'uploadedAt':received,'etag':'example'}

class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name);self.db=archive.connect(self.root)
    def tearDown(self):
        self.db.close();self.temp.cleanup()
    def test_upsert_deduplicates_and_ignores_stale_reports(self):
        with self.db:
            self.assertTrue(archive.ingest(self.db,item()))
            self.assertFalse(archive.ingest(self.db,item()))
            self.assertTrue(archive.ingest(self.db,item(cost=12,received='2026-11-06T04:00:00.000Z')))
            self.assertFalse(archive.ingest(self.db,item(cost=8)))
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM reports').fetchone()[0],1)
        self.assertEqual(self.db.execute('SELECT material_cost FROM reports').fetchone()[0],12)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM category_usage').fetchone()[0],4)
    def test_snapshots_have_a_latest_device_view_not_summed_history(self):
        with self.db:
            archive.ingest(self.db,item());archive.ingest(self.db,item(day='2026-11-06',cost=20))
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM reports').fetchone()[0],2)
        self.assertEqual(self.db.execute('SELECT material_cost FROM latest_device_reports').fetchone()[0],20)
    def test_invalid_payload_rolls_back_and_never_advances_checkpoint(self):
        bad=item();bad['report']['client']='PRIVATE'
        def fetch(token,params):return {'version':1,'reports':[item(),bad],'cursor':None,'through':'2026-11-06T05:00:00Z'},100
        with self.assertRaises(ValueError):archive.pull(self.db,'test',fetch)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM reports').fetchone()[0],0)
        self.assertIsNone(self.db.execute("SELECT value FROM sync_state WHERE key='checkpoint'").fetchone())
    def test_pagination_and_failed_later_page_preserve_checkpoint_for_retry(self):
        def first(token,params):
            if 'cursor' not in params:return {'version':1,'reports':[item()],'cursor':'next','through':'2026-11-06T05:00:00Z'},100
            raise RuntimeError('Network failure')
        with self.assertRaises(RuntimeError):archive.pull(self.db,'test',first)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM reports').fetchone()[0],1)
        self.assertIsNone(self.db.execute("SELECT value FROM sync_state WHERE key='checkpoint'").fetchone())
        def retry(token,params):return {'version':1,'reports':[item()],'cursor':None,'through':'2026-11-06T05:00:00Z'},100
        result=archive.pull(self.db,'test',retry)
        self.assertEqual(result['reports_changed'],0)
        self.assertEqual(self.db.execute("SELECT value FROM sync_state WHERE key='checkpoint'").fetchone()[0],'2026-11-06T05:00:00Z')
    def test_csv_html_and_database_backup_are_retrievable(self):
        with self.db:archive.ingest(self.db,item())
        archive.export(self.db,self.root);archive.backup(self.db,self.root)
        self.assertIn('9.45',(self.root/'reports.csv').read_text())
        self.assertIn('Latest report per device',(self.root/'index.html').read_text())
        with closing(archive.sqlite3.connect(next((self.root/'backups').glob('*.sqlite3')))) as copy:
            self.assertEqual(copy.execute('PRAGMA integrity_check').fetchone()[0],'ok')
            self.assertEqual(copy.execute('SELECT COUNT(*) FROM reports').fetchone()[0],1)
    def test_different_hosts_keep_independent_download_checkpoints(self):
        def fetch(token,params):return {'version':1,'reports':[],'cursor':None,'through':'2026-11-06T05:00:00Z'},77
        archive.pull(self.db,'test',fetch,checkpoint_key='checkpoint:pages')
        self.assertIsNone(self.db.execute("SELECT value FROM sync_state WHERE key='checkpoint'").fetchone())
        self.assertEqual(self.db.execute("SELECT value FROM sync_state WHERE key='checkpoint:pages'").fetchone()[0],'2026-11-06T05:00:00Z')
    @unittest.skipUnless(archive.os.name=='nt','Windows only')
    def test_dpapi_round_trip(self):
        secret=b'test-only-not-a-production-secret';encrypted=archive.dpapi(secret,True)
        self.assertNotIn(secret,encrypted);self.assertEqual(archive.dpapi(encrypted,False),secret)

if __name__=='__main__':unittest.main()
