// Adapter retains the existing report/archive API contract while storing data in D1.
export class D1Bucket {
  constructor(db) { this.db=db; }
  async put(key,body) {
    const bytes=new TextEncoder().encode(body);
    const etag=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(b=>b.toString(16).padStart(2,'0')).join('');
    await this.db.prepare('INSERT INTO archive_objects(object_key,body,etag,uploaded_at,size) VALUES (?,?,?,?,?) ON CONFLICT(object_key) DO UPDATE SET body=excluded.body,etag=excluded.etag,uploaded_at=excluded.uploaded_at,size=excluded.size')
      .bind(key,body,etag,new Date().toISOString(),bytes.length).run();
  }
  async get(key) {
    const row=await this.db.prepare('SELECT body FROM archive_objects WHERE object_key=?').bind(key).first();
    return row?{text:async()=>row.body}:null;
  }
  async list({prefix='',limit=100,cursor}) {
    limit=Math.min(Math.max(limit,1),100);
    const last=cursor?atob(cursor):'';
    if(cursor && (!last.startsWith(prefix)||last.length>1024))throw new Error('Invalid cursor');
    const result=await this.db.prepare('SELECT object_key,etag,uploaded_at,size FROM archive_objects WHERE object_key>=? AND object_key<? AND object_key>? ORDER BY object_key LIMIT ?')
      .bind(prefix,prefix+'\uffff',last,limit+1).all();
    const rows=result.results||[],truncated=rows.length>limit,shown=rows.slice(0,limit);
    return {objects:shown.map(row=>({key:row.object_key,etag:row.etag,uploaded:new Date(row.uploaded_at),size:row.size})),truncated,cursor:truncated?btoa(shown.at(-1).object_key):undefined};
  }
}
