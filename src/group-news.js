import { HttpError } from './errors.js';

const forecasts = new Map();
async function forecast(lat, lon, refresh) {
  const key = lat + ',' + lon;
  const cached = forecasts.get(key);
  if (cached?.until > Date.now() && (!refresh || cached.retryAt>Date.now())) return cached.promise;
  if (forecasts.size >= 500) forecasts.delete(forecasts.keys().next().value);
  const entry = {until: Date.now() + 60000, retryAt: Date.now() + 60000};
  entry.promise = (async () => {
    const response = await fetch('https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=' + lat + '&lon=' + lon, {
      headers: {'User-Agent':'MoumouOA/1.0 https://oa.example.com/'},
      signal: AbortSignal.timeout(8000), redirect:'error'
    });
    if (!response.ok) throw new Error('weather');
    const {properties} = await response.json();
    const hours = properties.timeseries.slice(0, 80).map(({time,data}) => {
      const {air_temperature, relative_humidity, wind_speed, wind_from_direction} = data.instant.details;
      return {time, temperature:air_temperature, humidity:relative_humidity, wind:wind_speed,
        direction:wind_from_direction, symbol:(data.next_1_hours || data.next_6_hours)?.summary.symbol_code};
    });
    if (!Number.isFinite(hours[0]?.temperature)) throw new Error('weather');
    entry.until = Date.parse(response.headers.get('expires')) || Date.now() + 900000;
    return hours;
  })();
  forecasts.set(key, entry);
  return entry.promise;
}

export function mountGroupNews(app, {pool, permit, audit, transaction, text, identity}) {
  app.get('/api/group-news', async (req,res) => {
    if (!req.user.permissions.includes('news.publish')) permit(req.user,'business.read');
    const {rows} = await pool.query(`SELECT id,title,body,category,author,published_at AS "publishedAt"
      FROM group_news WHERE withdrawn_at IS NULL ORDER BY id DESC`);
    res.json({items:rows});
  });
  app.post('/api/group-news', async (req,res) => {
    permit(req.user,'news.publish');
    const title = text(req.body?.title,'动态标题',60);
    const body = text(req.body?.body,'动态正文',2000);
    const category = text(req.body?.category,'分类',8);
    const item = await transaction(pool, async db => {
      const {rows:[row]} = await db.query(`INSERT INTO group_news(title,body,category,author)
        VALUES($1,$2,$3,$4) RETURNING id`,[title,body,category,req.user.name]);
      await audit(db,req.user,'news.publish','group_news',row.id,{title});
      return row;
    });
    res.status(201).json(item);
  });
  app.delete('/api/group-news/:id', async (req,res) => {
    permit(req.user,'news.publish');
    const id = identity(req.params.id);
    await transaction(pool, async db => {
      const {rows:[row]} = await db.query('UPDATE group_news SET withdrawn_at=now() WHERE id=$1 AND withdrawn_at IS NULL RETURNING title',[id]);
      if (!row) throw new HttpError(404,'该动态已撤下或不存在。');
      await audit(db,req.user,'news.withdraw','group_news',id,row);
    });
    res.json({id});
  });
  app.post('/api/local-weather', async (req,res) => {
    if (!req.user.permissions.includes('news.publish')) permit(req.user,'business.read');
    const {lat,lon} = req.body ?? {};
    if (!Number.isFinite(lat) || Math.abs(lat)>90 || !Number.isFinite(lon) || Math.abs(lon)>180)
      throw new HttpError(400,'位置无效。');
    try {
      res.json({hours:await forecast(lat.toFixed(1),lon.toFixed(1),req.body.refresh===true)});
    } catch { throw new HttpError(503,'暂时无法获取天气。'); }
  });
}
