const express = require('express');
const { Pool } = require('pg');
const crypto = require('crypto');
const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');

const app = express();
app.use(express.json({limit:'128kb'}));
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
  res.setHeader('Access-Control-Allow-Headers','Content-Type, Authorization, X-Admin-Key, X-Owner-Private-Key');
  res.setHeader('Access-Control-Allow-Methods','GET, POST, PATCH, DELETE, OPTIONS');
  if(req.method==='OPTIONS') return res.sendStatus(204);
  next();
});

const pool = new Pool({connectionString:process.env.DATABASE_URL, max:5});
async function initDb(){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS minecraft_worlds(user_id text PRIMARY KEY,world jsonb NOT NULL DEFAULT '{"blocks":[]}'::jsonb,updated_at timestamptz NOT NULL DEFAULT now());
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
    CREATE TABLE IF NOT EXISTS game_play_stats(game_id text PRIMARY KEY,play_count bigint NOT NULL DEFAULT 0,updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS player_presence(user_id text PRIMARY KEY,total_seconds bigint NOT NULL DEFAULT 0 CHECK(total_seconds>=0),last_seen timestamptz NOT NULL DEFAULT now());
    ALTER TABLE player_presence DROP CONSTRAINT IF EXISTS player_presence_user_id_fkey;
    CREATE INDEX IF NOT EXISTS player_presence_last_seen ON player_presence(last_seen DESC);
    CREATE TABLE IF NOT EXISTS site_version_presence(session_id text PRIMARY KEY,version text NOT NULL,last_seen timestamptz NOT NULL DEFAULT now());
    ALTER TABLE site_version_presence ADD COLUMN IF NOT EXISTS user_id text;
    CREATE INDEX IF NOT EXISTS site_version_presence_seen ON site_version_presence(last_seen DESC);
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
    ALTER TABLE player_messages ADD COLUMN IF NOT EXISTS sender_user_id text REFERENCES player_profiles(user_id) ON DELETE SET NULL;
    CREATE INDEX IF NOT EXISTS player_messages_sender_rate ON player_messages(sender_user_id,user_id,created_at DESC);
    DROP TABLE IF EXISTS player_inbox_codes;
    CREATE TABLE IF NOT EXISTS site_owner(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),user_id text UNIQUE NOT NULL REFERENCES player_profiles(user_id) ON DELETE CASCADE,claimed_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS game_staff(user_id text PRIMARY KEY REFERENCES player_profiles(user_id) ON DELETE CASCADE,granted_at timestamptz NOT NULL DEFAULT now(),granted_by text NOT NULL REFERENCES player_profiles(user_id));
    CREATE TABLE IF NOT EXISTS player_mail_limits(sender_id text NOT NULL REFERENCES player_profiles(user_id) ON DELETE CASCADE,recipient_id text NOT NULL REFERENCES player_profiles(user_id) ON DELETE CASCADE,last_sent_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(sender_id,recipient_id));
    CREATE TABLE IF NOT EXISTS player_contact_requests(id bigserial PRIMARY KEY,requester_id text NOT NULL REFERENCES player_profiles(user_id) ON DELETE CASCADE,recipient_id text NOT NULL REFERENCES player_profiles(user_id) ON DELETE CASCADE,status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected')),created_at timestamptz NOT NULL DEFAULT now(),responded_at timestamptz,UNIQUE(requester_id,recipient_id),CHECK(requester_id<>recipient_id));
    CREATE INDEX IF NOT EXISTS player_contact_requests_recipient ON player_contact_requests(recipient_id,status,created_at DESC);
    CREATE TABLE IF NOT EXISTS player_contacts(user_a text NOT NULL REFERENCES player_profiles(user_id) ON DELETE CASCADE,user_b text NOT NULL REFERENCES player_profiles(user_id) ON DELETE CASCADE,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_a,user_b),CHECK(user_a<user_b));
    CREATE TABLE IF NOT EXISTS player_chat_messages(id bigserial PRIMARY KEY,sender_id text NOT NULL REFERENCES player_profiles(user_id) ON DELETE CASCADE,recipient_id text NOT NULL REFERENCES player_profiles(user_id) ON DELETE CASCADE,message text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),read_at timestamptz,CHECK(sender_id<>recipient_id));
    CREATE INDEX IF NOT EXISTS player_chat_messages_pair ON player_chat_messages(sender_id,recipient_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS player_update_notices(user_id text PRIMARY KEY,last_notified_version text NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS snake_arena_scores(player_key text PRIMARY KEY,username text NOT NULL,best_score bigint NOT NULL DEFAULT 0,updated_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS snake_arena_scores_best ON snake_arena_scores(best_score DESC,updated_at ASC);
    CREATE TABLE IF NOT EXISTS snake_arena_daily(day date NOT NULL,player_key text NOT NULL,username text NOT NULL,score bigint NOT NULL DEFAULT 0,updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(day,player_key));
    CREATE INDEX IF NOT EXISTS snake_arena_daily_score ON snake_arena_daily(day,score DESC,updated_at ASC);
  `);
  await pool.query(`INSERT INTO player_update_notices(user_id,last_notified_version) SELECT user_id,'3.10.7' FROM player_profiles ON CONFLICT(user_id) DO NOTHING`);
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

app.post('/api/update-delay-access',async(req,res)=>{const expected=process.env.UPDATE_DELAY_CODE_HASH||'';const submitted=crypto.createHash('sha256').update(String(req.body?.code||'')).digest('hex');if(!expected||!safeEqual(submitted,expected))return res.status(401).json({valid:false,error:expected?'De code is niet juist.':'Codecontrole is nog niet ingesteld.'});res.json({valid:true})});
app.get('/api/game-plays',async(req,res)=>{try{const q=await pool.query('SELECT game_id,play_count::text FROM game_play_stats ORDER BY play_count DESC,updated_at DESC LIMIT 100');res.set('Cache-Control','no-store');res.json({rows:q.rows})}catch(e){console.error('Game popularity',e);res.status(503).json({error:'Populariteitsgegevens zijn tijdelijk niet beschikbaar.'})}});
app.post('/api/game-plays/:gameId',async(req,res)=>{const gameId=String(req.params.gameId||'');if(!/^[a-z0-9][a-z0-9-]{0,39}$/.test(gameId))return res.status(400).json({error:'Ongeldige game.'});try{const q=await pool.query('INSERT INTO game_play_stats(game_id,play_count) VALUES($1,1) ON CONFLICT(game_id) DO UPDATE SET play_count=game_play_stats.play_count+1,updated_at=now() RETURNING play_count::text',[gameId]);res.set('Cache-Control','no-store');res.json({ok:true,play_count:q.rows[0].play_count})}catch(e){console.error('Game play count',e);res.status(503).json({error:'Spelstart kon niet worden geregistreerd.'})}});
function validGame(s){return typeof s==='string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(s)}
function validTournamentGame(s){return s==='coin-clicker'||s==='2048'||s==='reaction-clicker'||s==='drive-mad'}
function adminOnly(req,res,next){
  const supplied=Buffer.from(String(req.headers['x-admin-key']||''));
  const expected=Buffer.from(String(process.env.ADMIN_INBOX_KEY||''));
  if(!expected.length || supplied.length!==expected.length || !crypto.timingSafeEqual(supplied,expected))
    return res.status(401).json({error:'Inboxcode is niet juist.'});
  next();
}
function ownerPrivateOnly(req,res,next){
  const supplied=String(req.headers['x-owner-private-key']||req.headers['x-admin-key']||'');
  const expected=String(process.env.OWNER_PRIVATE_INBOX_KEY||'');
  if(!expected)return res.status(503).json({error:'De eigenaarcode is nog niet ingesteld.'});
  if(!safeEqual(supplied,expected))return res.status(401).json({error:'De eigenaarcode is niet juist.'});
  next();
}
async function ownerAccountOnly(req,res,next){
  try{const q=await pool.query('SELECT 1 FROM site_owner WHERE singleton=true AND user_id=$1',[req.player.id]);if(!q.rowCount)return res.status(403).json({error:'Alleen het gekoppelde eigenaaraccount kan staff beheren.'});next();}catch(e){console.error(e);res.status(500).json({error:'Eigenaarcontrole is mislukt.'});}
}
let ownerVerifyAttempts=new Map();
app.post('/api/owner-settings/verify',(req,res)=>{const ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim();const now=Date.now();const prior=ownerVerifyAttempts.get(ip)||{count:0,at:now};if(now-prior.at>10*60*1000){prior.count=0;prior.at=now}if(prior.count>=8)return res.status(429).json({error:'Te veel pogingen. Probeer over 10 minuten opnieuw.'});prior.count++;ownerVerifyAttempts.set(ip,prior);const expected=process.env.OWNER_SETTINGS_CODE_HASH||'';const submitted=crypto.createHash('sha256').update(String(req.body?.code||'')).digest('hex');if(!expected||!safeEqual(submitted,expected))return res.status(401).json({valid:false,error:'De eigenaarcode is niet juist.'});ownerVerifyAttempts.delete(ip);res.set('Cache-Control','no-store');res.json({valid:true})});

app.get('/api/snake-arena/leaderboard',async(req,res)=>{
  try{
    const [globalRows,dailyRows]=await Promise.all([
      pool.query('SELECT username,best_score AS score FROM snake_arena_scores ORDER BY best_score DESC,updated_at ASC LIMIT 10'),
      pool.query("SELECT username,score FROM snake_arena_daily WHERE day=(now() AT TIME ZONE 'Europe/Brussels')::date ORDER BY score DESC,updated_at ASC LIMIT 10")
    ]);
    res.set('Cache-Control','no-store');
    res.json({global:globalRows.rows,daily:dailyRows.rows});
  }catch(e){console.error('Snake leaderboard',e);res.status(503).json({error:'Klassement tijdelijk niet beschikbaar.'})}
});
app.get('/health',(req,res)=>res.json({ok:true,service:'gaming-wabskie-api'}));
app.get('/api/profile',auth,async(req,res)=>{
  const q=await pool.query('SELECT p.username,p.created_at,EXISTS(SELECT 1 FROM site_owner o WHERE o.user_id=p.user_id) AS is_owner,EXISTS(SELECT 1 FROM game_staff st WHERE st.user_id=p.user_id) AS is_staff FROM player_profiles p WHERE p.user_id=$1',[req.player.id]);
  res.json({profile:q.rows[0]||null});
});
app.post('/api/update-notice/check',auth,async(req,res)=>{
  const version=String(req.body?.version||'').trim();
  if(!/^\\d+\\.\\d+\\.\\d+$/.test(version))return res.status(400).json({error:'Ongeldig versienummer.'});
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    let q=await client.query('SELECT last_notified_version FROM player_update_notices WHERE user_id=$1 FOR UPDATE',[req.player.id]);
    if(!q.rowCount){
      await client.query('INSERT INTO player_update_notices(user_id,last_notified_version) VALUES($1,$2)',[req.player.id,version]);
      await client.query('COMMIT');
      return res.json({notify:false,version});
    }
    const previous=q.rows[0].last_notified_version;
    const notify=previous!==version;
    if(notify)await client.query('UPDATE player_update_notices SET last_notified_version=$2,updated_at=now() WHERE user_id=$1',[req.player.id,version]);
    await client.query('COMMIT');
    res.set('Cache-Control','no-store');
    res.json({notify,previous_version:previous,version});
  }catch(e){await client.query('ROLLBACK');console.error('Update notice check',e);res.status(500).json({error:'Updatebericht kon niet worden gecontroleerd.'});}
  finally{client.release();}
});
app.post('/api/owner/claim',auth,ownerPrivateOnly,async(req,res)=>{
  const p=await pool.query('SELECT 1 FROM player_profiles WHERE user_id=$1',[req.player.id]);
  if(!p.rowCount)return res.status(409).json({error:'Kies eerst je gebruikersnaam voordat je eigenaar wordt.'});
  await pool.query('INSERT INTO site_owner(singleton,user_id) VALUES(true,$1) ON CONFLICT(singleton) DO NOTHING',[req.player.id]);
  const owner=await pool.query('SELECT user_id FROM site_owner WHERE singleton=true');
  if(owner.rows[0]?.user_id!==req.player.id)return res.status(409).json({error:'Er is al een eigenaaraccount gekoppeld.'});
  res.json({ok:true,is_owner:true});
});
app.get('/api/players/search',auth,async(req,res)=>{
  const q=String(req.query.q||'').trim();
  if(q.length<2||q.length>16)return res.status(400).json({error:'Typ minstens 2 tekens van een gebruikersnaam.'});
  const found=await pool.query(`SELECT p.username,EXISTS(SELECT 1 FROM site_owner o WHERE o.user_id=p.user_id) AS is_owner,EXISTS(SELECT 1 FROM game_staff st WHERE st.user_id=p.user_id) AS is_staff FROM player_profiles p WHERE p.user_id<>$1 AND p.username ILIKE $2 ORDER BY p.username LIMIT 10`,[req.player.id,'%'+q+'%']);
  res.json({rows:found.rows});
});
app.get('/api/owner/staff',auth,ownerPrivateOnly,ownerAccountOnly,async(req,res)=>{const q=await pool.query(`SELECT p.username,st.granted_at FROM game_staff st JOIN player_profiles p ON p.user_id=st.user_id ORDER BY p.username`);res.json({rows:q.rows});});
app.post('/api/owner/staff',auth,ownerPrivateOnly,ownerAccountOnly,async(req,res)=>{const username=String(req.body?.username||'').trim();if(!/^[A-Za-z0-9_]{3,16}$/.test(username))return res.status(400).json({error:'Vul een geldige gebruikersnaam in.'});const p=await pool.query('SELECT user_id,username FROM player_profiles WHERE lower(username)=lower($1)',[username]);if(!p.rowCount)return res.status(404).json({error:'Deze speler bestaat nog niet of heeft nog geen profiel.'});if(p.rows[0].user_id===req.player.id)return res.status(400).json({error:'De eigenaar heeft al eigenaarrechten.'});await pool.query('INSERT INTO game_staff(user_id,granted_by) VALUES($1,$2) ON CONFLICT(user_id) DO NOTHING',[p.rows[0].user_id,req.player.id]);res.json({ok:true,username:p.rows[0].username});});
app.delete('/api/owner/staff/:username',auth,ownerPrivateOnly,ownerAccountOnly,async(req,res)=>{const q=await pool.query('DELETE FROM game_staff st USING player_profiles p WHERE st.user_id=p.user_id AND lower(p.username)=lower($1) RETURNING p.username',[String(req.params.username||'')]);if(!q.rowCount)return res.status(404).json({error:'Deze speler heeft geen staff-schildje.'});res.json({ok:true,username:q.rows[0].username});});
app.post('/api/player-mail',auth,async(req,res)=>{
  const username=String(req.body?.username||'').trim(),subject=String(req.body?.subject||'').trim(),message=String(req.body?.message||'').trim();
  if(!/^[A-Za-z0-9_]{3,16}$/.test(username)||subject.length<2||subject.length>80||message.length<2||message.length>1000)return res.status(400).json({error:'Vul een geldige speler, onderwerp en bericht in.'});
  const sender=await pool.query('SELECT username FROM player_profiles WHERE user_id=$1',[req.player.id]);
  if(!sender.rowCount)return res.status(409).json({error:'Kies eerst je gebruikersnaam.'});
  const target=await pool.query('SELECT user_id FROM player_profiles WHERE lower(username)=lower($1)',[username]);
  if(!target.rowCount)return res.status(404).json({error:'Deze speler bestaat niet.'});
  const recipient=target.rows[0].user_id;if(recipient===req.player.id)return res.status(400).json({error:'Je kunt jezelf geen bericht sturen.'});
  const limit=await pool.query(`INSERT INTO player_mail_limits(sender_id,recipient_id,last_sent_at) VALUES($1,$2,now()) ON CONFLICT(sender_id,recipient_id) DO UPDATE SET last_sent_at=now() WHERE player_mail_limits.last_sent_at<=now()-interval '5 minutes' RETURNING last_sent_at`,[req.player.id,recipient]);
  if(!limit.rowCount)return res.status(429).json({error:'Je kunt deze speler één mail per 5 minuten sturen.'});
  const saved=await pool.query('INSERT INTO player_messages(user_id,sender_user_id,sender_name,subject,message) VALUES($1,$2,$3,$4,$5) RETURNING id',[recipient,req.player.id,sender.rows[0].username,subject,message]);
  res.json({ok:true,id:saved.rows[0].id});
});
app.post('/api/contact-requests',auth,async(req,res)=>{
  const username=String(req.body?.username||'').trim();
  if(!/^[A-Za-z0-9_]{3,16}$/.test(username))return res.status(400).json({error:'Ongeldige gebruikersnaam.'});
  const target=await pool.query('SELECT user_id,username FROM player_profiles WHERE lower(username)=lower($1)',[username]);
  if(!target.rowCount)return res.status(404).json({error:'Deze speler bestaat niet. Controleer de exacte gebruikersnaam.'});
  const recipient=target.rows[0].user_id;
  if(recipient===req.player.id)return res.status(400).json({error:'Je kunt jezelf niet toevoegen.'});
  const [a,b]=[req.player.id,recipient].sort();
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const contact=await client.query('SELECT 1 FROM player_contacts WHERE user_a=$1 AND user_b=$2 FOR UPDATE',[a,b]);
    if(contact.rowCount){await client.query('COMMIT');return res.status(409).json({error:'Jullie zijn al vrienden.'})}
    const reverse=await client.query("SELECT id FROM player_contact_requests WHERE requester_id=$1 AND recipient_id=$2 AND status='pending' FOR UPDATE",[recipient,req.player.id]);
    if(reverse.rowCount){
      await client.query("UPDATE player_contact_requests SET status='accepted',responded_at=now() WHERE id=$1",[reverse.rows[0].id]);
      await client.query('INSERT INTO player_contacts(user_a,user_b) VALUES($1,$2) ON CONFLICT DO NOTHING',[a,b]);
      await client.query('COMMIT');
      return res.json({ok:true,accepted:true,username:target.rows[0].username,message:'Jullie zijn nu vrienden!'});
    }
    const prior=await client.query("SELECT id,status FROM player_contact_requests WHERE requester_id=$1 AND recipient_id=$2 FOR UPDATE",[req.player.id,recipient]);
    if(prior.rowCount&&prior.rows[0].status==='pending'){
      await client.query('COMMIT');
      return res.status(409).json({error:'Je vriendschapsverzoek wacht nog op antwoord.'});
    }
    const q=await client.query("INSERT INTO player_contact_requests(requester_id,recipient_id,status,created_at,responded_at) VALUES($1,$2,'pending',now(),NULL) ON CONFLICT(requester_id,recipient_id) DO UPDATE SET status='pending',created_at=now(),responded_at=NULL RETURNING id",[req.player.id,recipient]);
    await client.query('COMMIT');
    res.json({ok:true,id:q.rows[0].id,accepted:false,message:'Vriendschapsverzoek verzonden.'});
  }catch(e){await client.query('ROLLBACK');console.error('Contact request:',e);res.status(500).json({error:'Vriendschapsverzoek kon niet worden verzonden. Probeer opnieuw.'})}
  finally{client.release()}
});
app.get('/api/chats',auth,async(req,res)=>{
  const q=await pool.query(`
    SELECT p.username,m.message AS last_message,m.created_at AS last_message_at,
      (SELECT count(*)::int FROM player_chat_messages unread
       WHERE unread.sender_id=p.user_id AND unread.recipient_id=$1 AND unread.read_at IS NULL) AS unread_count
    FROM player_contacts c
    JOIN player_profiles p ON p.user_id=CASE WHEN c.user_a=$1 THEN c.user_b ELSE c.user_a END
    LEFT JOIN LATERAL (
      SELECT message,created_at FROM player_chat_messages
      WHERE (sender_id=$1 AND recipient_id=p.user_id) OR (sender_id=p.user_id AND recipient_id=$1)
      ORDER BY created_at DESC LIMIT 1
    ) m ON true
    WHERE c.user_a=$1 OR c.user_b=$1
    ORDER BY m.created_at DESC NULLS LAST,p.username ASC
  `,[req.player.id]);
  res.set('Cache-Control','no-store');res.json({rows:q.rows});
});
app.get('/api/contacts',auth,async(req,res)=>{
  const [incoming,outgoing,contacts]=await Promise.all([
    pool.query(`SELECT r.id,p.username,EXISTS(SELECT 1 FROM site_owner o WHERE o.user_id=p.user_id) AS is_owner,EXISTS(SELECT 1 FROM game_staff st WHERE st.user_id=p.user_id) AS is_staff,r.created_at FROM player_contact_requests r JOIN player_profiles p ON p.user_id=r.requester_id WHERE r.recipient_id=$1 AND r.status='pending' ORDER BY r.created_at DESC`,[req.player.id]),
    pool.query(`SELECT r.id,p.username,r.created_at FROM player_contact_requests r JOIN player_profiles p ON p.user_id=r.recipient_id WHERE r.requester_id=$1 AND r.status='pending' ORDER BY r.created_at DESC`,[req.player.id]),
    pool.query(`SELECT p.username,EXISTS(SELECT 1 FROM site_owner o WHERE o.user_id=p.user_id) AS is_owner,EXISTS(SELECT 1 FROM game_staff st WHERE st.user_id=p.user_id) AS is_staff FROM player_contacts c JOIN player_profiles p ON p.user_id=CASE WHEN c.user_a=$1 THEN c.user_b ELSE c.user_a END WHERE c.user_a=$1 OR c.user_b=$1 ORDER BY p.username`,[req.player.id])
  ]);
  res.json({incoming:incoming.rows,outgoing:outgoing.rows,contacts:contacts.rows});
});
app.patch('/api/contact-requests/:id',auth,async(req,res)=>{
  const id=Number(req.params.id),status=String(req.body?.status||'');if(!Number.isSafeInteger(id)||id<1||!['accepted','rejected'].includes(status))return res.status(400).json({error:'Ongeldig contactverzoek.'});
  const q=await pool.query(`UPDATE player_contact_requests SET status=$2,responded_at=now() WHERE id=$1 AND recipient_id=$3 AND status='pending' RETURNING requester_id,recipient_id`,[id,status,req.player.id]);
  if(!q.rowCount)return res.status(404).json({error:'Dit contactverzoek is niet meer beschikbaar.'});
  if(status==='accepted'){const [a,b]=[q.rows[0].requester_id,q.rows[0].recipient_id].sort();await pool.query('INSERT INTO player_contacts(user_a,user_b) VALUES($1,$2) ON CONFLICT DO NOTHING',[a,b]);}
  res.json({ok:true,status});
});
app.get('/api/chat/:username',auth,async(req,res)=>{
  const target=await pool.query('SELECT user_id,username FROM player_profiles WHERE lower(username)=lower($1)',[String(req.params.username||'')]);if(!target.rowCount)return res.status(404).json({error:'Speler niet gevonden.'});
  const other=target.rows[0].user_id,[a,b]=[req.player.id,other].sort();const allowed=await pool.query('SELECT 1 FROM player_contacts WHERE user_a=$1 AND user_b=$2',[a,b]);if(!allowed.rowCount)return res.status(403).json({error:'Chatten kan pas nadat jullie allebei het contact hebben aanvaard.'});
  await pool.query('UPDATE player_chat_messages SET read_at=COALESCE(read_at,now()) WHERE recipient_id=$1 AND sender_id=$2 AND read_at IS NULL',[req.player.id,other]);
  const messages=await pool.query(`SELECT id,sender_id,message,created_at,read_at FROM player_chat_messages WHERE (sender_id=$1 AND recipient_id=$2) OR (sender_id=$2 AND recipient_id=$1) ORDER BY created_at DESC LIMIT 100`,[req.player.id,other]);
  res.json({username:target.rows[0].username,rows:messages.rows.reverse()});
});
app.post('/api/chat/:username',auth,async(req,res)=>{
  const message=String(req.body?.message||'').trim();if(message.length<1||message.length>2000)return res.status(400).json({error:'Een chatbericht mag 1 tot 2000 tekens bevatten.'});
  const target=await pool.query('SELECT user_id FROM player_profiles WHERE lower(username)=lower($1)',[String(req.params.username||'')]);if(!target.rowCount)return res.status(404).json({error:'Speler niet gevonden.'});
  const other=target.rows[0].user_id,[a,b]=[req.player.id,other].sort();const allowed=await pool.query('SELECT 1 FROM player_contacts WHERE user_a=$1 AND user_b=$2',[a,b]);if(!allowed.rowCount)return res.status(403).json({error:'Chatten kan pas nadat jullie allebei het contact hebben aanvaard.'});
  const q=await pool.query('INSERT INTO player_chat_messages(sender_id,recipient_id,message) VALUES($1,$2,$3) RETURNING id,created_at',[req.player.id,other,message]);res.json({ok:true,message:q.rows[0]});
});
function normalizeUsernameForModeration(value){
  return String(value||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
    .replace(/[0]/g,'o').replace(/[1!|]/g,'i').replace(/[3]/g,'e')
    .replace(/[4@]/g,'a').replace(/[5$]/g,'s').replace(/[7]/g,'t')
    .replace(/[^a-z0-9]/g,'');
}
function isBlockedUsername(value){
  const normalized=normalizeUsernameForModeration(value);
  const blocked=['neger','nigger','nigga','fuck','fack','shit','bitch','cunt','asshole','faggot','kanker','tering','tyfus','mongool','retard','hoer','slet','lul','kut','dick'];
  return blocked.some(word=>normalized.includes(word));
}
app.post('/api/profile',auth,async(req,res)=>{
  const username=String(req.body.username||'').trim();
  if(!/^[A-Za-z0-9_]{3,16}$/.test(username))
    return res.status(400).json({error:'Kies 3 tot 16 tekens: alleen letters, cijfers en _.'});
  if(isBlockedUsername(username))
    return res.status(400).json({error:'Deze gebruikersnaam is niet toegestaan. Kies een nette naam zonder scheldwoorden of beledigende termen.'});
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
app.post('/api/presence',auth,async(req,res)=>{const q=await pool.query(`INSERT INTO player_presence(user_id,total_seconds,last_seen) VALUES($1,0,now()) ON CONFLICT(user_id) DO UPDATE SET total_seconds=player_presence.total_seconds+CASE WHEN player_presence.last_seen>now()-interval '90 seconds' THEN LEAST(60,GREATEST(0,FLOOR(EXTRACT(EPOCH FROM(now()-player_presence.last_seen)))::bigint)) ELSE 0 END,last_seen=now() RETURNING total_seconds::text`,[req.player.id]);res.set('Cache-Control','no-store');res.json({total_seconds:q.rows[0].total_seconds})});
app.post('/api/presence/offline',auth,async(req,res)=>{const q=await pool.query(`UPDATE player_presence SET total_seconds=total_seconds+CASE WHEN last_seen>now()-interval '90 seconds' THEN LEAST(60,GREATEST(0,FLOOR(EXTRACT(EPOCH FROM(now()-last_seen)))::bigint)) ELSE 0 END,last_seen=now()-interval '91 seconds' WHERE user_id=$1 RETURNING total_seconds::text`,[req.player.id]);res.set('Cache-Control','no-store');res.json({ok:true,total_seconds:q.rows[0]?.total_seconds||'0'})});
app.post('/api/version-presence',async(req,res)=>{const suppliedId=String(req.body?.sessionId||''),version=String(req.body?.version||'');if(!/^[A-Za-z0-9_-]{16,80}$/.test(suppliedId)||!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version))return res.status(400).json({error:'Ongeldige versie-aanwezigheid.'});let userId=null;const bearer=String(req.headers.authorization||'');if(bearer.startsWith('Bearer ')){try{const check=await fetch(process.env.SUPABASE_URL+'/auth/v1/user',{headers:{apikey:process.env.SUPABASE_PUBLISHABLE_KEY,Authorization:bearer}});if(check.ok){const user=await check.json();userId=user.id||null}}catch(e){console.warn('Accountcontrole voor online teller:',e.message)}}const sessionId=userId?'account-'+userId:suppliedId;await pool.query('INSERT INTO site_version_presence(session_id,version,last_seen,user_id) VALUES($1,$2,now(),$3) ON CONFLICT(session_id) DO UPDATE SET version=EXCLUDED.version,last_seen=now(),user_id=EXCLUDED.user_id',[sessionId,version,userId]);res.set('Cache-Control','no-store');res.json({ok:true})});app.get('/api/version-presence',async(req,res)=>{const q=await pool.query("SELECT version,count(DISTINCT COALESCE(user_id,session_id))::int AS count FROM site_version_presence WHERE last_seen>now()-interval '45 seconds' GROUP BY version ORDER BY version DESC");res.set('Cache-Control','no-store');res.json({versions:q.rows})});
app.get('/api/online-leaderboard',async(req,res)=>{const q=await pool.query(`SELECT p.username,pp.total_seconds::text AS score,EXISTS(SELECT 1 FROM site_owner o WHERE o.user_id=p.user_id) AS is_owner,EXISTS(SELECT 1 FROM game_staff st WHERE st.user_id=p.user_id) AS is_staff FROM player_presence pp JOIN player_profiles p ON p.user_id=pp.user_id ORDER BY pp.total_seconds DESC,p.username ASC LIMIT 50`);const online=await pool.query(`SELECT count(*)::int AS count FROM player_presence WHERE last_seen>now()-interval '90 seconds'`);res.set('Cache-Control','no-store');res.json({rows:q.rows,online_count:online.rows[0].count})});
app.get('/api/leaderboard',async(req,res)=>{
  const game=String(req.query.game||'');
  if(!validTournamentGame(game)) return res.status(400).json({error:'Tournament niet beschikbaar in dit spel.'});
  const q=await pool.query(`SELECT p.username,MAX(s.score)::text AS score,EXISTS(SELECT 1 FROM site_owner o WHERE o.user_id=p.user_id) AS is_owner,EXISTS(SELECT 1 FROM game_staff st WHERE st.user_id=p.user_id) AS is_staff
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

app.get('/api/minecraft/world',auth,async(req,res)=>{
  try{
    const q=await pool.query('SELECT world,updated_at FROM minecraft_worlds WHERE user_id=$1',[req.player.id]);
    res.json({world:q.rows[0]?.world||null,updatedAt:q.rows[0]?.updated_at||null});
  }catch(e){console.error('Minecraft world load:',e);res.status(500).json({error:'Je wereld kon niet worden geladen.'})}
});
app.put('/api/minecraft/world',auth,async(req,res)=>{
  try{
    const blocks=req.body?.blocks;
    const allowed=new Set(['grass','dirt','stone','wood','brick','glass']);
    if(!Array.isArray(blocks)||blocks.length>1500||!blocks.every(b=>b&&Number.isInteger(b.x)&&b.x>=0&&b.x<16&&Number.isInteger(b.y)&&b.y>=0&&b.y<16&&Number.isInteger(b.z)&&b.z>=0&&b.z<16&&allowed.has(b.t)))
      return res.status(400).json({error:'De wereld bevat ongeldige blokken of is te groot.'});
    const world={blocks};
    await pool.query('INSERT INTO minecraft_worlds(user_id,world,updated_at) VALUES($1,$2::jsonb,now()) ON CONFLICT(user_id) DO UPDATE SET world=EXCLUDED.world,updated_at=now()',[req.player.id,JSON.stringify(world)]);
    res.json({ok:true,updatedAt:new Date().toISOString()});
  }catch(e){console.error('Minecraft world save:',e);res.status(500).json({error:'Je wereld kon niet worden opgeslagen.'})}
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
app.post('/api/admin/messages',ownerPrivateOnly,async(req,res)=>{
  const userId=String(req.body.user_id||''),subject=String(req.body.subject||'').trim(),message=String(req.body.message||'').trim();
  if(!userId||subject.length<2||subject.length>100||message.length<2||message.length>2000)return res.status(400).json({error:'Vul een speler, onderwerp en bericht in.'});
  const q=await pool.query(`INSERT INTO player_messages(user_id,sender_name,subject,message) SELECT user_id,'GAMING WABSKIE 👑',$2,$3 FROM player_profiles WHERE user_id=$1 RETURNING id`,[userId,subject,message]);
  if(!q.rowCount)return res.status(404).json({error:'Speleraccount niet gevonden.'});
  res.json({ok:true,id:q.rows[0].id});
});
app.post('/api/admin/version-requests/:id/approve',ownerPrivateOnly,async(req,res)=>{const id=Number(req.params.id),hours=Number(req.body?.hours);if(!Number.isSafeInteger(id)||id<1||!Number.isFinite(hours)||hours<1||hours>720)return res.status(400).json({error:'Kies een duur van 1 uur tot 30 dagen.'});const q=await pool.query("UPDATE version_requests SET status='approved',expires_at=now()+($2::text||' hours')::interval,reviewed_at=now() WHERE id=$1 AND status='pending' RETURNING requested_version,expires_at",[id,hours]);if(!q.rowCount)return res.status(404).json({error:'Dit verzoek is niet gevonden of is al behandeld.'});const expiry=new Date(q.rows[0].expires_at).toLocaleString('nl-BE');const p=await pool.query("INSERT INTO player_messages(user_id,sender_name,subject,message) SELECT user_id,'GAMING WABSKIE','Oudere versie goedgekeurd','De eigenaar heeft versie '||$2||' goedgekeurd voor '+$3+' uur. Je kunt deze versie nu openen via Versiegeschiedenis.' FROM version_requests WHERE id=$1 RETURNING id",[id,hours]);res.json({ok:true,expiresAt:q.rows[0].expires_at,version:q.rows[0].requested_version,hours})});
app.post('/api/admin/version-requests/:id/reject',ownerPrivateOnly,async(req,res)=>{
  const id=Number(req.params.id),reason=String(req.body?.reason||'').trim().slice(0,300);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'Ongeldig verzoek.'});
  const q=await pool.query(`UPDATE version_requests SET status='rejected',reviewed_at=now() WHERE id=$1 AND status='pending' RETURNING requested_version,user_id`,[id]);if(!q.rowCount)return res.status(404).json({error:'Dit verzoek is niet gevonden of al behandeld.'});
  await pool.query(`INSERT INTO player_messages(user_id,sender_name,subject,message) VALUES($1,'GAMING WABSKIE 👑','Oudere versie niet goedgekeurd',$2)`,[q.rows[0].user_id,'De eigenaar heeft je aanvraag voor versie '+q.rows[0].requested_version+' afgewezen.'+(reason?' Reden: '+reason:'')]);
  res.json({ok:true,version:q.rows[0].requested_version});
});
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
  const q=await pool.query(`SELECT id,user_id,username,NULL::text AS status,game_id AS game,reason,message,created_at,'feedback' AS type FROM game_feedback UNION ALL SELECT id,user_id,username,status,'older-version' AS game,'Oudere gameversie aanvragen ('||status||')' AS reason,'Gewenste versie: '||requested_version||E'\\n'||reason||CASE WHEN expires_at IS NOT NULL THEN E'\\nToestemming geldig tot: '||expires_at::text ELSE '' END AS message,created_at,'version_request' AS type FROM version_requests ORDER BY created_at DESC LIMIT 200`);
  res.json({rows:q.rows});
});
// ---- Voxelheim room multiplayer (WebSocket) -------------------------------
// Rooms are short-lived and hosted in this API process. A host owns the room;
// friends join with a six-character code. World edits and player positions are
// relayed in real time. The room closes when its host disconnects.
const minecraftRooms = new Map();
const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function makeRoomCode() {
  let code = '';
  for (let i = 0; i < 6; i++) code += ROOM_CODE_CHARS[crypto.randomInt(ROOM_CODE_CHARS.length)];
  return code;
}
function sendWs(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}
function roomBroadcast(room, payload, except = null) {
  for (const peer of room.peers) if (peer !== except) sendWs(peer, payload);
}
function removeMinecraftPeer(ws) {
  const room = ws.minecraftRoom;
  if (!room) return;
  room.peers.delete(ws);
  ws.minecraftRoom = null;
  if (room.host === ws) {
    roomBroadcast(room, { type: 'room:closed', reason: 'De maker heeft de wereld gesloten.' });
    for (const peer of room.peers) { peer.minecraftRoom = null; try { peer.close(1000, 'Host left'); } catch {} }
    minecraftRooms.delete(room.code);
  } else {
    roomBroadcast(room, { type: 'player:left', playerId: ws.minecraftPlayerId }, ws);
  }
}
function validRoomSeed(v) { return Number.isSafeInteger(v) && v > 0 && v <= 0x7fffffff; }
function validRoomPack(v) { return ['standard','furniture','security','both'].includes(v); }
function validPlayerState(v) {
  return v && [v.x,v.y,v.z,v.yaw].every(n => typeof n === 'number' && Number.isFinite(n)) &&
    Math.abs(v.x) <= 30000000 && Math.abs(v.z) <= 30000000 && v.y >= -64 && v.y <= 512;
}
const minecraftWss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
minecraftWss.on('connection', (ws) => {
  ws.minecraftPlayerId = crypto.randomUUID();
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return sendWs(ws, { type:'error', message:'Ongeldig multiplayerbericht.' }); }
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'room:lookup') {
      const code = String(msg.code || '').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6);
      const room = minecraftRooms.get(code);
      if (!room) return sendWs(ws, { type:'room:not-found', message:'Deze wereldcode bestaat niet meer.' });
      return sendWs(ws, { type:'room:found', code, seed:room.seed, pack:room.pack });
    }
    if (msg.type === 'room:create') {
      if (ws.minecraftRoom) return sendWs(ws, { type:'error', message:'Je zit al in een wereld.' });
      if (!validRoomSeed(msg.seed) || !validRoomPack(msg.pack)) return sendWs(ws, { type:'error', message:'Wereldinstellingen zijn ongeldig.' });
      let code;
      do { code = makeRoomCode(); } while (minecraftRooms.has(code));
      const room = { code, seed:msg.seed, pack:msg.pack, host:ws, peers:new Set([ws]), snapshot:null, createdAt:Date.now() };
      minecraftRooms.set(code, room); ws.minecraftRoom = room;
      return sendWs(ws, { type:'room:created', code, seed:room.seed, pack:room.pack, playerId:ws.minecraftPlayerId });
    }
    if (msg.type === 'room:join') {
      if (ws.minecraftRoom) return sendWs(ws, { type:'error', message:'Je zit al in een wereld.' });
      const code = String(msg.code || '').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6);
      const room = minecraftRooms.get(code);
      if (!room) return sendWs(ws, { type:'room:not-found', message:'Deze wereldcode bestaat niet meer. Vraag je vriend een nieuwe code te maken.' });
      if (room.peers.size >= 8) return sendWs(ws, { type:'error', message:'Deze wereld zit al vol (maximaal 8 spelers).' });
      if (msg.seed !== room.seed) return sendWs(ws, { type:'error', message:'De wereldcode hoort bij een andere wereld. Probeer opnieuw.' });
      ws.minecraftRoom = room; room.peers.add(ws);
      sendWs(ws, { type:'room:joined', code, seed:room.seed, pack:room.pack, playerId:ws.minecraftPlayerId, snapshot:room.snapshot,
        players:[...room.peers].filter(p=>p!==ws).map(p=>({playerId:p.minecraftPlayerId,state:p.minecraftState||null})) });
      roomBroadcast(room, { type:'player:joined', playerId:ws.minecraftPlayerId }, ws);
      return;
    }
    const room = ws.minecraftRoom;
    if (!room) return sendWs(ws, { type:'error', message:'Maak eerst een wereld of voer een wereldcode in.' });
    if (msg.type === 'room:snapshot') {
      if (room.host !== ws || !Array.isArray(msg.chunks) || msg.chunks.length > 24) return;
      let total = 0;
      for (const c of msg.chunks) {
        if (!c || !Number.isInteger(c.cx) || !Number.isInteger(c.cz) || typeof c.data !== 'string' || c.data.length > 45000) return;
        total += c.data.length;
      }
      if (total > 1100000) return sendWs(ws, { type:'error', message:'Je wereld is te groot om in één keer te delen. Maak een nieuwe gedeelde wereld.' });
      room.snapshot = { chunks:msg.chunks };
      roomBroadcast(room, { type:'room:snapshot', snapshot:room.snapshot }, ws);
      return;
    }
    if (msg.type === 'player:state') {
      if (!validPlayerState(msg.state)) return;
      ws.minecraftState = { x:msg.state.x, y:msg.state.y, z:msg.state.z, yaw:msg.state.yaw };
      roomBroadcast(room, { type:'player:state', playerId:ws.minecraftPlayerId, state:ws.minecraftState }, ws);
      return;
    }
    if (msg.type === 'block:change') {
      const b = msg.block;
      if (!b || ![b.x,b.y,b.z,b.id].every(Number.isInteger) || Math.abs(b.x)>30000000 || Math.abs(b.z)>30000000 || b.y<0 || b.y>=128 || b.id<0 || b.id>255) return;
      roomBroadcast(room, { type:'block:change', block:{x:b.x,y:b.y,z:b.z,id:b.id}, playerId:ws.minecraftPlayerId }, ws);
    }
  });
  ws.on('close', () => removeMinecraftPeer(ws));
  ws.on('error', () => removeMinecraftPeer(ws));
});

// ---- Snake Arena: public real-time multiplayer -----------------------------
// Each arena is a logical game server with a hard cap of 20 connected players.
// New arenas are created only when every existing arena is full.
const SNAKE_SERVER_CAPACITY = 20;
const snakeArenaWss = new WebSocketServer({ noServer:true, maxPayload:2048 });
const snakeArenaRooms = new Map();
let snakeArenaNextRoom = 1;
const SNAKE_W = 2400, SNAKE_H = 1600;
const SNAKE_COLORS = ['#52e39b','#54c7ff','#ff9d55','#d78cff','#ffe06b','#ff6f91','#7ce0d4','#a8a0ff'];
function snakeRand(min,max){return min+Math.random()*(max-min)}
function snakeFood(room,kind='normal',x=snakeRand(30,SNAKE_W-30),y=snakeRand(30,SNAKE_H-30)){return {id:crypto.randomUUID(),x,y,kind,value:kind==='mega'?50:10}}
function snakeLength(p){let total=0;for(let i=1;i<p.trail.length;i++)total+=Math.hypot(p.trail[i-1].x-p.trail[i].x,p.trail[i-1].y-p.trail[i].y);return total}
function snakeTrim(p){let total=0;for(let i=1;i<p.trail.length;i++){total+=Math.hypot(p.trail[i-1].x-p.trail[i].x,p.trail[i-1].y-p.trail[i].y);if(total>p.length){p.trail.length=i+1;break}}}
function snakeDrop(room,p){const count=Math.min(60,Math.max(2,Math.floor(snakeLength(p)/45)));for(let i=0;i<count;i++){const at=p.trail[Math.min(p.trail.length-1,Math.floor(i*(p.trail.length-1)/Math.max(1,count-1)))];if(at)room.food.push(snakeFood(room,'mega',at.x,at.y))}p.dropped=count}
function snakeRespawn(p){p.x=snakeRand(180,SNAKE_W-180);p.y=snakeRand(180,SNAKE_H-180);p.angle=snakeRand(-Math.PI,Math.PI);p.targetAngle=p.angle;p.boostUntil=0;p.magnetUntil=0;p.length=95;p.score=0;p.alive=true;p.dropped=0;p.trail=[];for(let i=0;i<18;i++)p.trail.push({x:p.x-Math.cos(p.angle)*i*5,y:p.y-Math.sin(p.angle)*i*5})}
function snakeSend(ws,data){if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(data))}

function snakeCreateRoom(privateCode=''){const id='arena-'+String(snakeArenaNextRoom++).padStart(3,'0');const room={id,privateCode,players:new Map(),food:[],powerups:[],tick:0};for(let i=0;i<1400;i++)room.food.push(snakeFood(room));for(let i=0;i<3;i++)room.powerups.push({id:crypto.randomUUID(),x:snakeRand(100,SNAKE_W-100),y:snakeRand(100,SNAKE_H-100),kind:i%2?'magnet':'boost'});snakeArenaRooms.set(id,room);return room}
function snakePrivateCode(){let code;do{code=crypto.randomBytes(3).toString('hex').toUpperCase()}while([...snakeArenaRooms.values()].some(r=>r.privateCode===code));return code}
async function snakeRecordScore(p){if(!p||!p.playerKey||!p.score)return;try{await pool.query('INSERT INTO snake_arena_scores(player_key,username,best_score) VALUES($1,$2,$3) ON CONFLICT(player_key) DO UPDATE SET username=EXCLUDED.username,best_score=GREATEST(snake_arena_scores.best_score,EXCLUDED.best_score),updated_at=now()',[p.playerKey,p.name,p.score]);await pool.query("INSERT INTO snake_arena_daily(day,player_key,username,score) VALUES((now() AT TIME ZONE 'Europe/Brussels')::date,$1,$2,$3) ON CONFLICT(day,player_key) DO UPDATE SET username=EXCLUDED.username,score=GREATEST(snake_arena_daily.score,EXCLUDED.score),updated_at=now()",[p.playerKey,p.name,p.score]);}catch(e){console.error('Snake score save',e)}}

function snakeChooseRoom(){const available=[...snakeArenaRooms.values()].filter(r=>!r.privateCode&&r.players.size<SNAKE_SERVER_CAPACITY).sort((a,b)=>a.players.size-b.players.size);return available[0]||snakeCreateRoom()}
function snakeSnapshot(room){const now=Date.now();const snakes=[...room.players.values()].map(p=>({id:p.id,name:p.name,color:p.color,x:p.x,y:p.y,angle:p.angle,alive:p.alive,score:p.score,length:Math.round(p.length/10),width:Math.min(32,17+p.score/100),dropped:p.dropped,boost:Math.max(0,p.boostUntil-now),magnet:Math.max(0,p.magnetUntil-now),trail:p.trail.filter((_,i)=>i%2===0)}));const king=[...room.players.values()].filter(p=>p.alive).sort((a,b)=>b.length-a.length||b.score-a.score)[0];return {type:'state',roomId:room.id,capacity:SNAKE_SERVER_CAPACITY,width:SNAKE_W,height:SNAKE_H,players:room.players.size,snakes,food:room.food.slice(0,1800),powerups:room.powerups,king:king?{id:king.id,name:king.name,x:king.x,y:king.y,length:Math.round(king.length/10),score:king.score}:null}}
function snakeRemove(ws){const room=ws.snakeRoom,p=ws.snakePlayer;if(p)snakeRecordScore(p);if(room){room.players.delete(ws);if(room.players.size===0){if(room.privateCode){setTimeout(()=>{if(room.players.size===0)snakeArenaRooms.delete(room.id)},30*60*1000)}else snakeArenaRooms.delete(room.id)}}ws.snakePlayer=null;ws.snakeRoom=null}
snakeArenaWss.on('connection',ws=>{ws.on('message',raw=>{let msg;try{msg=JSON.parse(raw.toString())}catch{return snakeSend(ws,{type:'error',message:'Ongeldig spelbericht.'})}if(!msg||typeof msg.type!=='string')return;
if(msg.type==='join'){if(ws.snakePlayer)return;let room;if(msg.createPrivate===true){room=snakeCreateRoom(snakePrivateCode())}else if(msg.roomCode){const code=String(msg.roomCode).toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6);room=[...snakeArenaRooms.values()].find(r=>r.privateCode===code);if(!room)return snakeSend(ws,{type:'error',message:'Deze privékamer bestaat niet meer. Vraag je vriend om een nieuwe code.'})}else room=snakeChooseRoom();if(room.players.size>=SNAKE_SERVER_CAPACITY)return snakeSend(ws,{type:'error',message:'Deze server zit vol. Probeer straks opnieuw.'});const name=String(msg.name||'Gast').replace(/[<>&"']/g,'').trim().slice(0,16)||'Gast';const color=SNAKE_COLORS.includes(msg.color)?msg.color:SNAKE_COLORS[0];const playerKey=/^[0-9a-f-]{36}$/i.test(String(msg.playerKey||''))?String(msg.playerKey):crypto.randomUUID();const p={id:crypto.randomUUID(),playerKey,name,color,score:0,length:95,alive:true,dropped:0,trail:[],x:0,y:0,angle:0,targetAngle:0,boostUntil:0,magnetUntil:0};snakeRespawn(p);room.players.set(ws,p);ws.snakePlayer=p;ws.snakeRoom=room;return snakeSend(ws,{type:'joined',id:p.id,roomId:room.id,privateCode:room.privateCode||'',capacity:SNAKE_SERVER_CAPACITY,players:room.players.size})}if(msg.type==='steer'){const p=ws.snakePlayer;if(p&&p.alive&&Number.isFinite(msg.angle))p.targetAngle=Math.max(-Math.PI,Math.min(Math.PI,msg.angle));return}if(msg.type==='respawn'){const p=ws.snakePlayer;if(p&&!p.alive){p.name=String(msg.name||p.name).replace(/[<>&"']/g,'').trim().slice(0,16)||p.name;p.color=SNAKE_COLORS.includes(msg.color)?msg.color:p.color;snakeRespawn(p)}return}});ws.on('close',()=>snakeRemove(ws));ws.on('error',()=>snakeRemove(ws))});
let snakeArenaTick=0;
setInterval(()=>{for(const room of snakeArenaRooms.values()){for(const p of room.players.values()){if(!p.alive)continue;if(Number.isFinite(p.targetAngle)){let diff=Math.atan2(Math.sin(p.targetAngle-p.angle),Math.cos(p.targetAngle-p.angle));diff=Math.max(-.105,Math.min(.105,diff));p.angle+=diff}const now=Date.now(),boosting=p.boostUntil>now;p.x+=Math.cos(p.angle)*(boosting?17.5:5.25);p.y+=Math.sin(p.angle)*(boosting?17.5:5.25);p.trail.unshift({x:p.x,y:p.y});snakeTrim(p);let hit=p.x<18||p.y<18||p.x>SNAKE_W-18||p.y>SNAKE_H-18;if(!hit){for(let i=12;i<p.trail.length;i+=3)if(Math.hypot(p.x-p.trail[i].x,p.y-p.trail[i].y)<Math.max(17,Math.min(32,17+p.score/100))){hit=true;break}}if(!hit){for(const other of room.players.values()){if(other===p||!other.alive)continue;for(let i=7;i<other.trail.length;i+=3)if(Math.hypot(p.x-other.trail[i].x,p.y-other.trail[i].y)<Math.max(18,Math.min(33,18+(other.score||0)/100))){hit=true;break}if(hit)break}}if(hit){p.alive=false;snakeDrop(room,p);snakeRecordScore(p);continue}for(let i=room.food.length-1;i>=0;i--){const f=room.food[i];let d=Math.hypot(p.x-f.x,p.y-f.y);if(p.magnetUntil>now&&d<260){const pull=Math.min(13,d*.12);f.x+=(p.x-f.x)/Math.max(1,d)*pull;f.y+=(p.y-f.y)/Math.max(1,d)*pull;d=Math.hypot(p.x-f.x,p.y-f.y)}if(d<20){p.score+=f.value;p.length+=f.kind==='mega'?25:9;room.food.splice(i,1)}}for(let i=room.powerups.length-1;i>=0;i--){const power=room.powerups[i];if(Math.hypot(p.x-power.x,p.y-power.y)<27){if(power.kind==='boost')p.boostUntil=Date.now()+5000;else p.magnetUntil=Date.now()+8000;room.powerups.splice(i,1)}}}
while(room.food.filter(f=>f.kind==='normal').length<1400)room.food.push(snakeFood(room));if(room.food.length>2200)room.food.splice(0,room.food.length-2200);while(room.powerups.length<3&&Math.random()<.04)room.powerups.push({id:crypto.randomUUID(),x:snakeRand(100,SNAKE_W-100),y:snakeRand(100,SNAKE_H-100),kind:Math.random()<.5?'boost':'magnet'});if(++room.tick%2===0){const state=JSON.stringify(snakeSnapshot(room));for(const ws of room.players.keys())if(ws.readyState===WebSocket.OPEN)ws.send(state)}}},50);

const port=process.env.PORT||10000;
const httpServer = http.createServer(app);
httpServer.on('upgrade', (req, socket, head) => {
  const origin = req.headers.origin || '';
  if (!['/minecraft-mp','/snake-arena'].includes(req.url) || !allowedOrigins.has(origin)) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  if(req.url==='/minecraft-mp') minecraftWss.handleUpgrade(req, socket, head, ws => minecraftWss.emit('connection', ws, req));
  else snakeArenaWss.handleUpgrade(req, socket, head, ws => snakeArenaWss.emit('connection', ws, req));
});
initDb().then(()=>httpServer.listen(port,'0.0.0.0',()=>console.log('GAMING WABSKIE API listening on '+port)))
  .catch(e=>{console.error('Database initialization failed',e);process.exit(1)});
