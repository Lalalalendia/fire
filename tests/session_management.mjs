import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";

const origin = process.env.FIRE_TEST_ORIGIN || "http://127.0.0.1:8080";
const root = origin + "/api/v1/cabinet";
const container = process.env.PG_CONTAINER;
assert.ok(container, "run against the isolated PostgreSQL CI container");
const password = "session fixture password only";
const login = "session-" + randomUUID().slice(0, 12);
const otherLogin = login + "-other";

function sql(database, input) {
    return execFileSync("docker", ["exec", "-i", container, "psql", "-U", "postgres",
        "-d", database, "-v", "ON_ERROR_STOP=1", "-At"], {input, encoding:"utf8"});
}

// Exercise the additive migration on the original session/profile schema,
// independent of the fresh-install migration already exercised by the app.
const upgrade = "fire_session_upgrade";
execFileSync("docker", ["exec", container, "createdb", "-U", "postgres", upgrade]);
try {
    sql(upgrade, readFileSync("crates/fire-web/migrations/0001_cabinet.sql","utf8"));
    sql(upgrade, `
        INSERT INTO profiles(id,login,password_hash,recovery_hash)
        VALUES ('00000000-0000-4000-8000-000000000001','legacy-fixture','fixture',decode(repeat('11',32),'hex'));
        INSERT INTO sessions(token_hash,profile_id,expires_at)
        VALUES (decode(repeat('22',32),'hex'),'00000000-0000-4000-8000-000000000001','2030-01-01T00:00:00Z');
    `);
    sql(upgrade, readFileSync("crates/fire-web/migrations/0023_session_identity.sql","utf8"));
    assert.equal(sql(upgrade, `
        SELECT count(*) FROM sessions
        WHERE profile_id='00000000-0000-4000-8000-000000000001'
          AND token_hash=decode(repeat('22',32),'hex')
          AND expires_at='2030-01-01T00:00:00Z'
          AND session_id IS NOT NULL AND created_at IS NULL;
    `).trim(), "1");
} finally {
    execFileSync("docker", ["exec", container, "dropdb", "-U", "postgres", upgrade]);
}

async function call(path, status, {body, cookie, requestOrigin=origin}={}) {
    const headers={};
    if(cookie) headers.Cookie=cookie;
    if(body!==undefined) {
        headers["Content-Type"]="application/json";
        headers.Origin=requestOrigin;
    }
    const response=await fetch(root+path, {
        method:body===undefined?"GET":"POST",headers,
        body:body===undefined?undefined:JSON.stringify(body)
    });
    const data=await response.json().catch(()=>undefined);
    assert.ok([status].flat().includes(response.status), path+" status "+response.status);
    assert.equal(response.headers.get("cache-control"),"no-store");
    return {data,cookie:response.headers.get("set-cookie")?.split(";")[0],
        setCookie:response.headers.get("set-cookie"),status:response.status};
}
const first=await call("/register",201,{body:{login,password}});
const second=await call("/login",200,{body:{login,password}});
const outsider=await call("/register",201,{body:{login:otherLogin,password}});
const a=first.cookie,b=second.cookie,c=outsider.cookie;
const list=async cookie=>(await call("/sessions",200,{cookie})).data;
const revoke=(cookie,body,status=200,requestOrigin=origin)=>
    call("/sessions/revoke",status,{cookie,body,requestOrigin});
const renew=(cookie,status=200,requestOrigin=origin)=>
    call("/sessions/renew",status,{cookie,body:{},requestOrigin});

await call("/sessions",401);
await renew(a,403,"https://different.example");
const owned=await list(a), foreign=(await list(c))[0];
assert.equal(owned.length,2);
assert.equal(owned[0].current,true);
assert.equal(owned[1].current,false);
for(const row of owned) {
    assert.deepEqual(Object.keys(row).sort(),["created_at","current","expires_at","id"]);
    assert.ok(row.created_at);
}
const current=owned[0].id,target=owned[1].id;
const saved=(await call("/export",200,{cookie:a})).data;
await revoke(a,{scope:"session",session_id:foreign.id,password},404);
await revoke(a,{scope:"session",session_id:target,password:"wrong"},401);
await revoke(a,{scope:"others",password},403,"https://different.example");
assert.equal((await list(a)).length,2);

// Force a known remaining lifetime on a synthetic test session.
sql("fire_test", `UPDATE sessions SET expires_at=clock_timestamp()+interval '1 day' WHERE session_id='${current}';`);
const renewed=await renew(a);
assert.equal(renewed.cookie,a);
assert.ok(renewed.data.expires_in>29*24*60*60);
assert.ok(renewed.setCookie.includes("HttpOnly"));
const renewedExpiry=(await list(a))[0].expires_at;
await renew(a);
assert.equal((await list(a))[0].expires_at,renewedExpiry);

// Race renewal with revocation: even a successful concurrent renewal must not
// recreate a deleted session.
await Promise.all([renew(b,[200,401]),revoke(a,{scope:"session",session_id:target,password})]);
await renew(b,401);
await call("/accounts",401,{cookie:b});
assert.equal((await list(a)).length,1);
assert.deepEqual((await call("/export",200,{cookie:a})).data,saved);
assert.equal((await list(c)).length,1);

const third=(await call("/login",200,{body:{login,password}})).cookie;
const fourth=(await call("/login",200,{body:{login,password}})).cookie;
assert.equal((await revoke(a,{scope:"others",password})).data.revoked,2);
await call("/accounts",401,{cookie:third});
await call("/accounts",401,{cookie:fourth});
const expired=(await call("/login",200,{body:{login,password}})).cookie;
const expiredId=(await list(expired))[0].id;
sql("fire_test", `UPDATE sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE session_id='${expiredId}';`);
await renew(expired,401);
await call("/accounts",401,{cookie:expired});

const self=await revoke(a,{scope:"session",session_id:current,password});
assert.equal(self.data.current_revoked,true);
assert.ok(self.setCookie.includes("Max-Age=0"));
await renew(a,401);
await call("/accounts",401,{cookie:a});
const fresh=(await call("/login",200,{body:{login,password}})).cookie;
assert.deepEqual((await call("/export",200,{cookie:fresh})).data,saved);
const recovered=await call("/recover",200,{body:{
    login,recovery_code:first.data.recovery_code,password:password+" rotated"
}});
await renew(fresh,401);
assert.equal((await list(recovered.cookie)).length,1);
assert.equal((await list(c)).length,1);
console.log("Session identity, additive migration, renewal, expiry, scoped revocation, recovery and financial isolation passed.");
