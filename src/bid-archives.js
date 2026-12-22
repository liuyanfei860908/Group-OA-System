import multer from 'multer';
import { HttpError } from './errors.js';
import { tenderId } from './tender-projects.js';

export function uploadOne(limit) {
  const upload=multer({limits:{files:1,fields:5,fileSize:limit*1024*1024}}).single('file');
  return (req,res,next)=>upload(req,res,err=>{
    if(err || !req.file?.size) return next(new HttpError(400,`请选择一份不超过 ${limit} MB 的文件。`));
    const raw=req.file.originalname, decoded=Buffer.from(raw,'latin1').toString('utf8');
    req.file.label=(decoded.includes('\ufffd') ? raw : decoded).replace(/[\\/:*?"<>|\p{Cc}]/gu,'_').slice(-170);
    next();
  });
}

export function sendOutput(res,file){
  if(!file) throw new HttpError(404,'文件不存在。');
  const pdf=['pdf','signed','report'].includes(file.kind);
  res.attachment(file.name).type(pdf?'application/pdf':file.kind).set('Cache-Control','private, no-store');
  if(pdf) res.set('Content-Disposition',res.get('Content-Disposition').replace(/^attachment/,'inline'));
  res.send(file.document);
}

export function mountBidArchives(app,{pool,transaction,audit,archiveForUser,archivePermit}){
  const base='/api/tenders/archives/:id';
  app.get(base+'/outputs',archivePermit,async(req,res)=>{
    const a=await archiveForUser(req,pool);
    const {rows:items}=await pool.query('SELECT id,kind,name,created_at AS "createdAt" FROM bid_outputs WHERE archive_id=$1 ORDER BY id',[a.id]);
    res.json({items});
  });
  app.get(base+'/outputs/:file',archivePermit,async(req,res)=>{
    const a=await archiveForUser(req,pool);
    const id=tenderId(req.params.file,'文件编号错误');
    const {rows:[f]}=await pool.query('SELECT name,kind,document FROM bid_outputs WHERE archive_id=$1 AND id=$2',[a.id,id]);
    if(!f) throw new HttpError(404,'归档文件不存在。');
    await audit(pool,req.user,'tender.archive-export','tender-archives',a.id,{id,kind:f.kind},a.snapshot.lot.branchId);
    sendOutput(res,f);
  });
  app.post(base+'/signed',archivePermit,async(req,res,next)=>{
    const a=await archiveForUser(req,pool);
    if(!req.user.permissions.includes('tender.write') || !([a.snapshot.ownerId,a.snapshot.lot.makerId].includes(req.user.id)||req.user.permissions.includes('system.admin')))
      throw new HttpError(403,'仅制标人可以补传签章版。');
    req.archive=a;next();
  },uploadOne(400),async(req,res)=>{
    const f=req.file,a=req.archive;
    if(!/\.pdf$/i.test(f.label)||f.buffer.subarray(0,5).toString()!=='%PDF-'||!f.buffer.subarray(-2048).includes('%%EOF'))throw new HttpError(400,'请上传签章后的 PDF 文件。');
    await transaction(pool,async db=>{
      const locked=await db.query('SELECT id FROM tender_archives WHERE id=$1 FOR UPDATE',[a.id]);
      if(!locked.rowCount)throw new HttpError(409,'本版归档已移除，请刷新后查看。');
      await db.query(`INSERT INTO bid_outputs(archive_id,draft_id,revision,kind,name,document,actor)
        SELECT id,draft_id,revision,'signed',$2,$3,$4 FROM tender_archives WHERE id=$1`,[a.id,f.label,f.buffer,req.user.id]);
      await audit(db,req.user,'tender.signed','tender-archives',a.id,{revision:a.revision},a.snapshot.lot.branchId);
    });
    res.status(201).json({id:a.id});
  });
}
