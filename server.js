const express = require('express');
const { Pool } = require('pg');
const crypto = require('crypto');

const app = express();
app.use(express.json({limit:'32kb'}));
const allowedOrigins = new Set([
  'https://gaming-wabskie.onrender.com',
  'https://wabbedemuynckw-stack.github.io',
  'http://localhost:3000'
]);
app.use((req,res,next)=>{
  const origin=req.headers.origin;
  if(origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin',origin);
    res.setHeader('Vary','Origin');
  }
  res.setHeader('Access-Control-Allow-Headers','Content-Type, Authorization, X-Admin-Key');
  res.setHeader('Access-Control-Allow-Methods','GET, POST, PATCH, DELETE, OPTIONS');
  if(req.method==='OPTIONS') return res.sendStatus(204);
  next();
});

const pool = new Pool({connectionString:process.env.DATABASE_URL, max:5});
async function initDb(){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS player_profiles(
      user_id text PRIMARY KEY,
      username text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS player_profiles_username_lower
      ON player_profiles(lower(username));
    CREATE TABLE IF NOT EXISTS game_scores(
      id bigserial PRIMARY KEY,
      user_id text NOT NULL REFERENCES player_profiles(user_id) ON DELETE CASCADE,
      game_id text NOT NULL,
      score bigint NOT NULL CHECK(score >= 0),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(user_id,game_id)
    );
    CREATE INDEX IF NOT EXISTS game_scores_game_score ON game_scores(game_id,score DESC);
    CREATE TABLE IF NOT EXISTS player_presence(user_id text PRIMARY KEY REFERENCES player_profiles(user_id) ON DELETE CASCADE,total_seconds bigint NOT NULL DEFAULT 0 CHECK(total_seconds>=0),last_seen timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS player_presence_last_seen ON player_presence(last_seen DESC);
    CREATE TABLE IF NOT EXISTS game_feedback(
      id bigserial PRIMARY KEY,
      user_id text NOT NULL REFERENCES player_profiles(user_id) ON DELETE CASCADE,
      username text NOT NULL,
      game_id text NOT NULL,
      reason text NOT NULL,
      message text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS game_feedback_created ON game_feedback(created_at DESC);
    CREATE TABLE IF NOT EXISTS drive_mad_levels(
      id bigserial PRIMARY KEY,
      user_id text NOT NULL REFERENCES player_profiles(user_id) ON DELETE CASCADE,
      username text NOT NULL,
      title text NOT NULL,
      level_data jsonb NOT NULL,
      status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
      review_reason text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now(),
      reviewed_at timestamptz
    );
    CREATE INDEX IF NOT EXISTS drive_mad_levels_status_created ON drive_mad_levels(status,created_at DESC);
    CREATE TABLE IF NOT EXISTS version_requests(id bigserial PRIMARY KEY,user_id text NOT NULL REFERENCES player_profiles(user_id) ON DELETE CASCADE,username text NOT NULL,requested_version text NOT NULL,reason text NOT NULL,status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),created_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS version_requests_created ON version_requests(created_at DESC);
    ALTER TABLE version_requests ADD COLUMN IF NOT EXISTS expires_at timestamptz;
    ALTER TABLE version_requests ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
    CREATE TABLE IF NOT EXISTS player_messages(
      id bigserial PRIMARY KEY,
      user_id text NOT NULL REFERENCES player_profiles(user_id) ON DELETE CASCADE,
      sender_name text NOT NULL DEFAULT 'GAMING WABSKIE',
      subject text NOT NULL,
      message text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      read_at timestamptz
    );
    CREATE INDEX IF NOT EXISTS player_messages_user_created ON player_messages(user_id,created_at DESC);
  `);
}
async function auth(req,res,next){
  try{
    const header=req.headers.authorization||'';
    const token=header.startsWith('Bearer ')?header.slice(7):'';
    if(!token) return res.status(401).json({error:'Log in met je GAMING WABSKIE-account.'});
    const response=await fetch(process.env.SUPABASE_URL+'/auth/v1/user',{
      headers:{apikey:process.env.SUPABASE_PUBLISHABLE_KEY,Authorization:'Bearer '+token}
    });
    if(!response.ok) return res.status(401).json({error:'Je sessie is ongeldig. Log opnieuw in.'});
    req.player=await response.json();
    if(!req.player.id) return res.status(401).json({error:'Account kon niet worden gecontroleerd.'});
    next();
  }catch(e){console.error('Auth error',e);res.status(503).json({error:'Accountcontrole is tijdelijk niet beschikbaar.'})}
}

function safeEqual(a,b){
  const aa=Buffer.from(String(a||'')); const bb=Buffer.from(String(b||''));
  return aa.length===bb.length && aa.length>0 && crypto.timingSafeEqual(aa,bb);
}
function base64url(value){return Buffer.from(value).toString('base64url')}
function createVersionToken(exp=Date.now()+12*60*60*1000){
  const payload=base64url(JSON.stringify({purpose:'older-version-access',exp}));
  const signature=crypto.createHmac('sha256',process.env.VERSION_ACCESS_CODE_HASH).update(payload).digest('base64url');
  return payload+'.'+signature;
}
function verifyVersionToken(token){
  try{
    const [payload,signature]=String(token||'').split('.');
    if(!payload||!signature||!process.env.VERSION_ACCESS_CODE_HASH)return false;
    const expected=crypto.createHmac('sha256',process.env.VERSION_ACCESS_CODE_HASH).update(payload).digest();
    const actual=Buffer.from(signature,'base64url');
    if(actual.length!==expected.length||!crypto.timingSafeEqual(actual,expected))return false;
    const data=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));
    return data.purpose==='older-version-access'&&Number(data.exp)>Date.now();
  }catch{return false}
}
app.post('/api/version-access',async(req,res)=>{
  if(req.headers.authorization?.startsWith('Bearer ')){
    try{const header=req.headers.authorization,token=header.slice(7),response=await fetch(process.env.SUPABASE_URL+'/auth/v1/user',{headers:{apikey:process.env.SUPABASE_PUBLISHABLE_KEY,Authorization:'Bearer '+token}});if(!response.ok)return res.status(401).json({error:'Log opnieuw in.'});const player=await response.json(),version=String(req.body?.version||'');if(!/^\d+\.\d+\.\d+$/.test(version))return res.status(400).json({error:'Ongeldige versie.'});const q=await pool.query("SELECT expires_at FROM version_requests WHERE user_id=$1 AND requested_version=$2 AND status='approved' AND expires_at>now() ORDER BY expires_at DESC LIMIT 1",[player.id,version]);if(!q.rowCount)return res.status(403).json({error:'De eigenaar heeft deze versie nog niet goedgekeurd of de toestemming is verlopen.'});const exp=new Date(q.rows[0].expires_at).getTime();return res.json({token:createVersionToken(exp),expiresIn:Math.floor((exp-Date.now())/1000)});}catch(e){console.error('Version approval access',e);return res.status(503).json({error:'Toestemming kon niet gecontroleerd worden.'})}
  }
  if(!process.env.VERSION_ACCESS_CODE_HASH)return res.status(503).json({error:'Toegangscontrole is nog niet ingesteld.'});
  const submittedHash=crypto.createHash('sha256').update(String(req.body?.code||'')).digest('hex');
  if(!safeEqual(submittedHash,process.env.VERSION_ACCESS_CODE_HASH))return res.status(401).json({error:'De toegangscode is niet juist.'});
  res.json({token:createVersionToken(),expiresIn:43200});
});
app.get('/api/version-access/verify',(req,res)=>{
  const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
  res.json({valid:verifyVersionToken(token)});
});

function validGame(s){return typeof s==='string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(s)}
function validTournamentGame(s){return s==='coin-clicker'||s==='2048'||s==='reaction-clicker'}
function adminOnly(req,res,next){
  const supplied=Buffer.from(String(req.headers['x-admin-key']||''));
  const expected=Buffer.from(String(process.env.ADMIN_INBOX_KEY||''));
  if(!expected.length || supplied.length!==expected.length || !crypto.timingSafeEqual(supplied,expected))
    return res.status(401).json({error:'Inboxcode is niet juist.'});
  next();
}
let ownerVerifyAttempts=new Map();
app.post('/api/owner-settings/verify',(req,res)=>{const ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim();const now=Date.now();const prior=ownerVerifyAttempts.get(ip)||{count:0,at:now};if(now-prior.at>10*60*1000){prior.count=0;prior.at=now}if(prior.count>=8)return res.status(429).json({error:'Te veel pogingen. Probeer over 10 minuten opnieuw.'});prior.count++;ownerVerifyAttempts.set(ip,prior);const expected=process.env.OWNER_SETTINGS_CODE_HASH||'';const submitted=crypto.createHash('sha256').update(String(req.body?.code||'')).digest('hex');if(!expected||!safeEqual(submitted,expected))return res.status(401).json({valid:false,error:'De eigenaarcode is niet juist.'});ownerVerifyAttempts.delete(ip);res.set('Cache-Control','no-store');res.json({valid:true})});
app.get('/health',(req,res)=>res.json({ok:true,service:'gaming-wabskie-api'}));
app.get('/api/profile',auth,async(req,res)=>{
  const q=await pool.query('SELECT username,created_at FROM player_profiles WHERE user_id=$1',[req.player.id]);
  res.json({profile:q.rows[0]||null});
});
app.post('/api/profile',auth,async(req,res)=>{
  const username=String(req.body.username||'').trim();
  if(!/^[A-Za-z0-9_]{3,16}$/.test(username))
    return res.status(400).json({error:'Kies 3 tot 16 tekens: alleen letters, cijfers en _.'});
  try{
    const q=await pool.query(`INSERT INTO player_profiles(user_id,username) VALUES($1,$2)
      ON CONFLICT(user_id) DO UPDATE SET username=EXCLUDED.username
      RETURNING username,created_at`,[req.player.id,username]);
    res.json({profile:q.rows[0]});
  }catch(e){
    if(e.code==='23505') return res.status(409).json({error:'Deze gebruikersnaam is al bezet. Kies een andere.'});
    console.error(e);res.status(500).json({error:'Gebruikersnaam opslaan lukte niet.'});
  }
});
app.post('/api/presence',auth,async(req,res)=>{const profile=await pool.query('SELECT 1 FROM player_profiles WHERE user_id=$1',[req.player.id]);if(!profile.rowCount)return res.status(409).json({error:'Kies eerst je unieke gebruikersnaam.'});const q=await pool.query(`INSERT INTO player_presence(user_id,total_seconds,last_seen) VALUES($1,0,now()) ON CONFLICT(user_id) DO UPDATE SET total_seconds=player_presence.total_seconds+CASE WHEN player_presence.last_seen>now()-interval '90 seconds' THEN LEAST(60,GREATEST(0,FLOOR(EXTRACT(EPOCH FROM(now()-player_presence.last_seen)))::bigint)) ELSE 0 END,last_seen=now() RETURNING total_seconds::text`,[req.player.id]);res.set('Cache-Control','no-store');res.json({total_seconds:q.rows[0].total_seconds})});
app.get('/api/online-leaderboard',async(req,res)=>{const q=await pool.query(`SELECT p.username,pp.total_seconds::text AS score FROM player_presence pp JOIN player_profiles p ON p.user_id=pp.user_id ORDER BY pp.total_seconds DESC,p.username ASC LIMIT 50`);const online=await pool.query(`SELECT count(*)::int AS count FROM player_presence WHERE last_seen>now()-interval '90 seconds'`);res.json({rows:q.rows,online_count:online.rows[0].count})});
app.get('/api/leaderboard',async(req,res)=>{
  const game=String(req.query.game||'');
  if(!validTournamentGame(game)) return res.status(400).json({error:'Tournament niet beschikbaar in dit spel.'});
  const q=await pool.query(`SELECT p.username,MAX(s.score)::text AS score
    FROM game_scores s JOIN player_profiles p ON p.user_id=s.user_id
    WHERE s.game_id=$1 GROUP BY p.user_id,p.username
    ORDER BY MAX(s.score) DESC,p.username ASC LIMIT 50`,[game]);
  res.json({rows:q.rows});
});
app.post('/api/scores',auth,async(req,res)=>{
  const game=String(req.body.game||''); const score=Number(req.body.score);
  if(!validTournamentGame(game)||!Number.isSafeInteger(score)||score<0)
    return res.status(400).json({error:'Spel of score is ongeldig.'});
  const profile=await pool.query('SELECT 1 FROM player_profiles WHERE user_id=$1',[req.player.id]);
  if(!profile.rowCount) return res.status(409).json({error:'Kies eerst je unieke gebruikersnaam.'});
  const q=await pool.query(`INSERT INTO game_scores(user_id,game_id,score) VALUES($1,$2,$3)
    ON CONFLICT(user_id,game_id) DO UPDATE SET score=GREATEST(game_scores.score,EXCLUDED.score),updated_at=now()
    RETURNING score::text`,[req.player.id,game,score]);
  res.json({score:q.rows[0].score});
});
app.post('/api/feedback',auth,async(req,res)=>{
  const game=String(req.body.game||''); const reason=String(req.body.reason||'').trim(); const message=String(req.body.message||'').trim();
  if(!validGame(game)||!reason||message.length<8||message.length>1000)
    return res.status(400).json({error:'Vul een geldige reden en een bericht van 8 tot 1000 tekens in.'});
  const p=await pool.query('SELECT username FROM player_profiles WHERE user_id=$1',[req.player.id]);
  const feedbackUsername=p.rows[0]?.username||'Speler';
  const recent=await pool.query(`SELECT 1 FROM game_feedback WHERE user_id=$1 AND created_at>now()-interval '7 days' LIMIT 1`,[req.player.id]);
  if(recent.rowCount) return res.status(429).json({error:'Je hebt al feedback gestuurd. Je kunt na 7 dagen opnieuw iets insturen.'});
  await pool.query('INSERT INTO game_feedback(user_id,username,game_id,reason,message) VALUES($1,$2,$3,$4,$5)',[req.player.id,feedbackUsername,game,reason,message]);
  res.json({ok:true});
});

function validDriveMadLevel(data){
  if(!data||typeof data!=='object'||data.width!==12||data.height!==8||!Array.isArray(data.tiles)||data.tiles.length!==8)return false;
  if(!data.tiles.every(row=>typeof row==='string'&&row.length===12&&/^[.#SFRBJCX]+$/.test(row)))return false;
  const flat=data.tiles.join('');
  return (flat.match(/S/g)||[]).length===1&&(flat.match(/F/g)||[]).length===1&&(flat.match(/[.#SFRBJCX]/g)||[]).length>=8;
}
app.get('/api/drive-mad/levels',async(req,res)=>{
  const q=await pool.query(`SELECT id,title,username,level_data,created_at FROM drive_mad_levels WHERE status='approved' ORDER BY reviewed_at DESC NULLS LAST,created_at DESC LIMIT 100`);
  res.json({rows:q.rows});
});
app.post('/api/drive-mad/levels',auth,async(req,res)=>{
  const title=String(req.body.title||'').trim();
  const level=req.body.level;
  if(title.length<3||title.length>32||!validDriveMadLevel(level))
    return res.status(400).json({error:'Geef je level een naam van 3 tot 32 tekens en plaats precies één start en finish.'});
  const pending=await pool.query(`SELECT count(*)::int AS n FROM drive_mad_levels WHERE user_id=$1 AND status='pending'`,[req.player.id]);
  if(pending.rows[0].n>=5)return res.status(429).json({error:'Je hebt al 5 levels die op beoordeling wachten.'});
  const p=await pool.query('SELECT username FROM player_profiles WHERE user_id=$1',[req.player.id]);
  const username=p.rows[0]?.username||'Speler';
  const q=await pool.query(`INSERT INTO drive_mad_levels(user_id,username,title,level_data) VALUES($1,$2,$3,$4) RETURNING id,title,status,created_at`,[req.player.id,username,title,level]);
  res.json({ok:true,level:q.rows[0]});
});
app.get('/api/admin/drive-mad/levels',adminOnly,async(req,res)=>{
  const q=await pool.query(`SELECT id,title,username,level_data,status,review_reason,created_at FROM drive_mad_levels ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END,created_at DESC LIMIT 200`);
  res.json({rows:q.rows});
});
app.patch('/api/admin/drive-mad/levels/:id',adminOnly,async(req,res)=>{
  const id=Number(req.params.id),status=String(req.body.status||''),reason=String(req.body.reason||'').trim();
  if(!Number.isSafeInteger(id)||id<1||!['approved','rejected'].includes(status))
    return res.status(400).json({error:'Ongeldige beoordeling.'});
  if(status==='rejected'&&(reason.length<3||reason.length>300))
    return res.status(400).json({error:'Vul bij weigeren een reden van 3 tot 300 tekens in.'});
  const q=await pool.query(`UPDATE drive_mad_levels SET status=$2,review_reason=$3,reviewed_at=now() WHERE id=$1 AND status='pending' RETURNING id,status`,[id,status,reason]);
  if(!q.rowCount)return res.status(404).json({error:'Dit level bestaat niet meer of is al beoordeeld.'});
  res.json({ok:true,level:q.rows[0]});
});

app.post('/api/version-requests',auth,async(req,res)=>{const version=String(req.body?.version||'').trim(),reason=String(req.body?.reason||'').trim();if(!/^\d+\.\d+\.\d+$/.test(version)||reason.length<8||reason.length>500)return res.status(400).json({error:'Vul een versie zoals 3.7.0 en een reden van 8 tot 500 tekens in.'});const p=await pool.query('SELECT username FROM player_profiles WHERE user_id=$1',[req.player.id]);if(!p.rowCount)return res.status(409).json({error:'Kies eerst je unieke gebruikersnaam.'});const recent=await pool.query("SELECT 1 FROM version_requests WHERE user_id=$1 AND created_at>now()-interval '24 hours' LIMIT 1",[req.player.id]);if(recent.rowCount)return res.status(429).json({error:'Je kunt één verzoek per 24 uur sturen.'});const q=await pool.query('INSERT INTO version_requests(user_id,username,requested_version,reason) VALUES($1,$2,$3,$4) RETURNING id',[req.player.id,p.rows[0].username,version,reason]);res.json({ok:true,id:q.rows[0].id})});
app.get('/api/my-inbox-code',auth,async(req,res)=>{
  const secret=process.env.PLAYER_INBOX_SECRET||process.env.ADMIN_INBOX_KEY||process.env.VERSION_ACCESS_CODE_HASH;
  if(!secret)return res.status(503).json({error:'Persoonlijke inboxcode is tijdelijk niet beschikbaar.'});
  const digest=crypto.createHmac('sha256',secret).update('player-inbox:'+req.player.id).digest('hex');
  const code=String(BigInt('0x'+digest.slice(0,16))%10000000000n).padStart(10,'0');
  res.set('Cache-Control','no-store');res.json({code});
});
app.get('/api/messages',auth,async(req,res)=>{
  const q=await pool.query(`SELECT id,sender_name,subject,message,created_at,read_at FROM player_messages WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100`,[req.player.id]);
  res.json({rows:q.rows});
});
app.patch('/api/messages/:id/read',auth,async(req,res)=>{
  const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'Ongeldig bericht.'});
  const q=await pool.query('UPDATE player_messages SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id',[id,req.player.id]);
  if(!q.rowCount)return res.status(404).json({error:'Bericht niet gevonden.'});
  res.json({ok:true});
});
app.delete('/api/messages/:id',auth,async(req,res)=>{
  const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'Ongeldig bericht.'});
  const q=await pool.query('DELETE FROM player_messages WHERE id=$1 AND user_id=$2 RETURNING id',[id,req.player.id]);
  if(!q.rowCount)return res.status(404).json({error:'Bericht niet gevonden.'});
  res.json({ok:true});
});
app.post('/api/admin/messages',adminOnly,async(req,res)=>{
  const userId=String(req.body.user_id||''),subject=String(req.body.subject||'').trim(),message=String(req.body.message||'').trim();
  if(!userId||subject.length<2||subject.length>100||message.length<2||message.length>2000)
    return res.status(400).json({error:'Vul een speler, onderwerp en bericht in.'});
  const q=await pool.query(`INSERT INTO player_messages(user_id,sender_name,subject,message) SELECT user_id,'GAMING WABSKIE',$2,$3 FROM player_profiles WHERE user_id=$1 RETURNING id`,[userId,subject,message]);
  if(!q.rowCount)return res.status(404).json({error:'Speleraccount niet gevonden.'});
  res.json({ok:true,id:q.rows[0].id});
});
app.post('/api/admin/version-requests/:id/approve',adminOnly,async(req,res)=>{const id=Number(req.params.id),hours=Number(req.body?.hours);if(!Number.isSafeInteger(id)||id<1||!Number.isFinite(hours)||hours<1||hours>720)return res.status(400).json({error:'Kies een duur van 1 uur tot 30 dagen.'});const q=await pool.query("UPDATE version_requests SET status='approved',expires_at=now()+($2::text||' hours')::interval,reviewed_at=now() WHERE id=$1 AND status='pending' RETURNING requested_version,expires_at",[id,hours]);if(!q.rowCount)return res.status(404).json({error:'Dit verzoek is niet gevonden of is al behandeld.'});const expiry=new Date(q.rows[0].expires_at).toLocaleString('nl-BE');const p=await pool.query("INSERT INTO player_messages(user_id,sender_name,subject,message) SELECT user_id,'GAMING WABSKIE','Oudere versie goedgekeurd','De eigenaar heeft versie '||$2||' goedgekeurd voor '+$3+' uur. Je kunt deze versie nu openen via Versiegeschiedenis.' FROM version_requests WHERE id=$1 RETURNING id",[id,hours]);res.json({ok:true,expiresAt:q.rows[0].expires_at,version:q.rows[0].requested_version,hours})});
app.delete('/api/admin/inbox/:id',adminOnly,async(req,res)=>{
  const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'Ongeldig inboxbericht.'});
  const table=req.query.type==='version_request'?'version_requests':'game_feedback';
  const q=await pool.query('DELETE FROM '+table+' WHERE id=$1 RETURNING id',[id]);
  if(!q.rowCount)return res.status(404).json({error:'Inboxbericht niet gevonden.'});
  res.json({ok:true});
});
app.delete('/api/admin/drive-mad/levels/:id',adminOnly,async(req,res)=>{
  const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'Ongeldig level.'});
  const q=await pool.query('DELETE FROM drive_mad_levels WHERE id=$1 RETURNING id',[id]);
  if(!q.rowCount)return res.status(404).json({error:'Level niet gevonden.'});
  res.json({ok:true});
});
app.get('/api/admin/inbox',adminOnly,async(req,res)=>{
  const q=await pool.query(`SELECT id,user_id,username,game_id AS game,reason,message,created_at,'feedback' AS type FROM game_feedback UNION ALL SELECT id,user_id,username,'older-version' AS game,'Oudere gameversie aanvragen ('||status||')' AS reason,'Gewenste versie: '||requested_version||E'\\n'||reason||CASE WHEN expires_at IS NOT NULL THEN E'\\nToestemming geldig tot: '||expires_at::text ELSE '' END AS message,created_at,'version_request' AS type FROM version_requests ORDER BY created_at DESC LIMIT 200`);
  res.json({rows:q.rows});
});
const port=process.env.PORT||10000;
initDb().then(()=>app.listen(port,'0.0.0.0',()=>console.log('GAMING WABSKIE API listening on '+port)))
  .catch(e=>{console.error('Database initialization failed',e);process.exit(1)});
