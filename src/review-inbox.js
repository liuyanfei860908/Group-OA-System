import { HttpError } from './errors.js';
import { completedLedgerReviews, pendingLedgerReviews } from './ledger.js';
import { tenderProposalReviewInbox } from './tender-library.js';
import { tenderReviewInbox } from './tender-projects.js';

const pageSize = 30;
const kinds = new Set(['contracts','changes','invoices','payments','tenders','library-proposals']);

export function reviewQueries(user, completed, filters = {}) {
  const sources = [completed ? completedLedgerReviews(user) : pendingLedgerReviews(user, filters)];
  if (completed || !['branchId','projectId','sector'].some(key => filters[key])) {
    sources.push(tenderReviewInbox(user, completed), tenderProposalReviewInbox(user, completed));
  }
  const values = [];
  const queries = sources.filter(source => source.sql).map(({ sql, values: parameters }) => {
    const offset = values.length;
    values.push(...parameters);
    return sql.replace(/\$(\d+)/g, (_, index) => '$' + (Number(index) + offset));
  });
  return { sql:queries.join(' UNION ALL '),values };
}

function pageNumber(value = '1') {
  if (typeof value !== 'string' || !/^[1-9]\d{0,7}$/.test(value)) throw new HttpError(400, '页码无效。');
  return Number(value);
}

function pageResult(rows, page) {
  return { items:rows.slice(0,pageSize),page,hasNext:rows.length>pageSize };
}

export function mountReviewInbox(app, { pool, transaction, audit }) {
  app.get('/api/reviews/pending', async (req,res) => {
    const page = pageNumber(req.query.page);
    const { branchId,projectId,sector } = req.query;
    const { sql,values } = reviewQueries(req.user,false,{branchId,projectId,sector});
    if (!sql) return res.json(pageResult([],page));
    const { rows } = await pool.query(`SELECT * FROM (${sql}) queue ORDER BY updated_at DESC,kind,id DESC
      LIMIT ${pageSize+1} OFFSET $${values.length+1}`, [...values,(page-1)*pageSize]);
    res.json(pageResult(rows,page));
  });

  app.get('/api/reviews/history', async (req,res) => {
    const page = pageNumber(req.query.page);
    const archived = req.query.archived === '1';
    const { sql,values } = reviewQueries(req.user,true);
    if (!sql) return res.json(pageResult([],page));
    const { rows } = await pool.query(`SELECT h.*,ar.archived_at FROM (${sql}) h LEFT JOIN personal_review_archives ar
      ON ar.reviewer_id=$${values.length+1} AND ar.kind=h.kind AND ar.review_id=h.id
      WHERE ar.archived_at IS ${archived ? 'NOT ' : ''}NULL ORDER BY h.occurred_at DESC,h.kind,h.id DESC
      LIMIT ${pageSize+1} OFFSET $${values.length+2}`, [...values,req.user.id,(page-1)*pageSize]);
    res.json(pageResult(rows,page));
  });

  app.put('/api/reviews/history/:kind/:id/archive', async (req,res) => {
    const { kind,id } = req.params;
    const archived = req.body?.archived;
    if (!kinds.has(kind) || !/^[1-9]\d{0,18}$/.test(id) || BigInt(id)>9223372036854775807n || typeof archived!=='boolean') {
      throw new HttpError(400,'无效的复核归档请求。');
    }
    const { sql,values } = reviewQueries(req.user,true);
    await transaction(pool,async db => {
      const match = sql && (await db.query(`SELECT 1 FROM (${sql}) h WHERE h.kind=$${values.length+1}
        AND h.id=$${values.length+2}::bigint`, [...values,kind,id])).rowCount;
      if (!match) throw new HttpError(404,'复核记录不存在或当前账号无权查看。');
      const result = archived
        ? await db.query(`INSERT INTO personal_review_archives(reviewer_id,kind,review_id) VALUES($1,$2,$3)
          ON CONFLICT DO NOTHING`, [req.user.id,kind,id])
        : await db.query('DELETE FROM personal_review_archives WHERE reviewer_id=$1 AND kind=$2 AND review_id=$3',
          [req.user.id,kind,id]);
      if (result.rowCount) await audit(db,req.user,archived?'review.archive':'review.restore',
        'personal_review_archives',id,{ kind });
    });
    res.json({ archived });
  });
}
