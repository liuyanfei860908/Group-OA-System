import { createHmac } from 'node:crypto';

export const deliveryChannels = ['wecom','dingtalk'];
const destinations={
  wecom:['qyapi.weixin.qq.com','/cgi-bin/webhook/send','key','WORKFLOW_WECOM_WEBHOOK_URL'],
  dingtalk:['oapi.dingtalk.com','/robot/send','access_token','WORKFLOW_DINGTALK_WEBHOOK_URL'],
};

export function workflowDeliveries(env=process.env) {
  const available=new Map();
  for (const [channel,[host,path,key,variable]] of Object.entries(destinations)) {
    try {
      const url=new URL(env[variable]);
      if (url.protocol==='https:' && url.host===host && url.pathname===path && !url.username && !url.password && url.searchParams.get(key)) {
        available.set(channel,{url,secret:channel==='dingtalk'?env.WORKFLOW_DINGTALK_SECRET:undefined});
      }
    } catch { /* Optional destination is not configured. */ }
  }
  return available;
}

export async function enqueueWorkflowDelivery(db,record,message) {
  const channels=record.sourceDefinition?.channels?.filter(channel=>deliveryChannels.includes(channel))??[];
  if (!channels.length) return;
  const link=new URL('/',process.env.APP_ORIGIN || 'http://localhost');
  link.hash='workflow-messages?request='+record.id;
  const body=[record.workflowName??'流程申请',record.applicantName,message,link.href].join('\n');
  await db.query(`INSERT INTO workflow_delivery_queue(request_id,channel,body)
    SELECT $1,unnest($2::text[]),$3`,[record.id,channels,body]);
}

export async function deliverWorkflowNotices(pool,send=fetch,env=process.env) {
  const channels=workflowDeliveries(env);
  if (!channels.size) return;
  const {rows}=await pool.query(`WITH ready AS (
    SELECT id FROM workflow_delivery_queue WHERE sent_at IS NULL AND attempts<6 AND next_attempt<=now()
      AND channel=ANY($1::text[]) ORDER BY id LIMIT 12 FOR UPDATE SKIP LOCKED)
    UPDATE workflow_delivery_queue q SET attempts=q.attempts+1,next_attempt=now()+interval '5 minutes'
    FROM ready WHERE q.id=ready.id RETURNING q.id,q.channel,q.body,q.attempts`,[[...channels.keys()]]);
  for (const job of rows) {
    const {url:destination,secret}=channels.get(job.channel);
    const url=new URL(destination);
    if (secret) {
      const timestamp=String(Date.now());
      const sign=createHmac('sha256',secret).update(timestamp+'\n'+secret).digest('base64');
      url.searchParams.set('timestamp',timestamp);
      url.searchParams.set('sign',sign);
    }
    let sent=false;
    try {
      const result=await send(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
        headers:{'Content-Type':'application/json'},body:JSON.stringify({msgtype:'text',text:{content:job.body}})});
      sent=result.ok && (await result.json()).errcode===0;
    } catch { /* The lease expires and the queue retries without logging provider credentials. */ }
    if (sent) {
      await pool.query('UPDATE workflow_delivery_queue SET sent_at=now() WHERE id=$1',[job.id]);
    } else {
      await pool.query("UPDATE workflow_delivery_queue SET next_attempt=now()+($2::int * interval '1 minute') WHERE id=$1",
        [job.id,Math.min(60,2**job.attempts)]);
    }
  }
}
