import { captureAssistStat } from './tournament-damage.js';
import { game, canvas } from './state.js';
import { combatNow } from './combat-clock.js';
import { dealDamage } from './combat-system.js';
import { createFighter } from './battle.js?v=palette-system-1';
import { withCharacterPalette } from './character-palettes.js?v=palette-exact-4';
import { BusterProjectile } from './buster-system.js';
import { checkSpinDashCollision, checkZeroSaberCollision } from './collisions.js';
import { emitWind } from './wind-effects.js';
import { HIGHWAY_WALLS } from './wall-system.js';
import { hitGutsStampede } from './wily.js';
import { hitEggmanSupport } from './eggman-supports.js';

const kit = {
    rock: { entry:'beam', prepare:120, start:(f,t,d)=>f.startRushJet(d), duration:1150, busy:f=>f.activeRush?.state==='jet' },
    protoman: { entry:'beam', entryMs:205, offset:72, prepare:65, shield:true, duration:680 },
    bass: { entry:'dash', start:f=>f.startRobotAction('kick'), duration:620 },
    wily: { entry:'dash', actor:'guts', sweep:true, duration:1800 },
    x: { entry:'beam', offset:-75, start:f=>f.startNova(), duration:560 },
    zero: { entry:'dash', offset:55, start:f=>f.startSaberAttack('FIREUP'), duration:760 },
    'megaman-zero': { entry:'beam', offset:68, shield:true, duration:1190,
        start:(f,t,d)=>f.beginWeapon('shieldThrow',t,d), delay:500 },
    sonic: { entry:'dash', flank:true, zigzag:true, duration:1850 },
    shadow: { entry:'native', aim:'rival', start(f,t) {
        if (!f.startShadowTeleport(t)) return false;
        f.brakeShadowTeleport();
        return true;
    }, duration:1900 },
    tails: { entry:'fly', flank:true, aim:'rival', offset:-190, start:(f,t)=>f.beginTechnique('cannon',t), duration:770 },
    knuckles: { entry:'dash', counter:true, offset:55, start:f=>f.startAction('parry'), duration:850 },
    'metal-sonic': { entry:'dash', flank:true, aim:'rival', offset:-180, start:(f,t)=>f.beginMetalTechnique('fireball',t), duration:530 },
    silver: { entry:'drop', exit:'up', start:(f,t,d)=>f.startTechnique('field',t,d,true), duration:1060 },
    eggman: { entry:'fly', offset:-55, start:(f,t)=>f.startMove('high',t), duration:750 },
    chaos: { entry:'walk', entryMs:740, offset:-100, start:(f,t)=>f.startSpecial('special_arm_wrap',t), duration:1300 },
    espio: { entry:'dash', spin:true, start:(f,t)=>f.startNinjaTechnique('drill',t), duration:720 },
    emerl: { entry:'beam', delay:260, start(f,t,d) {
        f.hasBuster=true;
        f.onBusterFired(3,d);
        game.projectiles.push(new BusterProjectile(f,3,d));
        return true;
    }, duration:560 }
};

const center = f => f.x + f.width/2;
const rivalSide = side => side==='p1' ? 'p2' : 'p1';
const clamp = (x,min,max) => Math.max(min,Math.min(max,x));
const entranceDuration = { beam:320, dash:490, fly:510, drop:360, water:250, native:90 };
const hitBy = new WeakMap();

export function teamAssistSlots(side) {
    const roster = game.teamFighters?.[side] ?? [];
    const active = game.teamActiveIndex?.[side] ?? 0;
    return roster.filter((_,index)=>index!==active);
}

export function resetTeamAssists() { game.teamAssists = {}; }
export function canAssist(fighter) { return Boolean(fighter?.health>0 && kit[fighter.characterId]); }

export function requestTeamAssist(side,slot=0) {
    const now = combatNow(), active = game[side], enemy = game[rivalSide(side)];
    const guest=side==='p1' && game.riftGuest?.slot===slot ? game.riftGuest : null;
    const reserve = guest?.reserve ?? teamAssistSlots(side)[slot];
    if (!canAssist(reserve) || !active || !enemy || active.health<=0 ||
        game.teamAssists?.[side] || now<(reserve.teamAssistReadyAt||0) ||
        active.tagLockedUntil>now || active.shadowFrozenBy ||
        !['0','go'].includes(game.countdown?.phase)) return false;

    const spec = guest?.buster ? {
        entry:'beam',offset:-65,duration:670,start(actor,target,direction) {
            actor.onBusterFired(3,direction);
            game.projectiles.push(new BusterProjectile(actor,3,direction));
            return true;
        }
    } : kit[reserve.characterId];
    const sideDirection = center(enemy)>=center(active) ? 1 : -1;
    const direction = spec.flank ? -sideDirection : sideDirection;
    const floor = active.feetY;
    const actor = createFighter(spec.actor ?? reserve.characterId,active.x,floor,active.controls);
    actor.teamAssistSide = side;
    actor.tournamentAssistOwner = reserve.characterId;
    if (spec.actor) { actor.manualRobot=true; actor.nextAttack=now; }
    if (actor.characterId==='bass') actor.setState('idle');
    actor.paletteIndex = reserve.paletteIndex;
    actor.isIntroActive = false;
    actor.introDone = true;
    if (actor.characterId==='megaman-zero') { actor.entry='beam'; actor.entryAt=now; }
    if (!spec.actor) {
        actor.health = reserve.health;
        actor.recoverableHealth = reserve.recoverableHealth;
    }
    const anchor = spec.aim==='rival' ? center(enemy) : center(active);
    const anchorX = clamp(anchor+direction*(spec.offset??0)-actor.width/2,game.cameraX+12,game.cameraX+canvas.width-actor.width-12);
    const edge = direction>0 ? game.cameraX-actor.width-100 : game.cameraX+canvas.width+100;
    const x = spec.sweep ? edge : anchorX;
    const groundY = floor-actor.height;
    const hoverY = groundY-(spec.entry==='fly'?62:0);
    const sideEntry = ['dash','fly','walk'].includes(spec.entry);
    const fromY = spec.entry==='drop' ? -actor.height-85 : hoverY;
    Object.assign(actor,{x:sideEntry?edge:x,y:fromY,facingDirection:direction,facingLeft:direction<0});
    const a = {active,reserve,actor,spec,direction,x,edge,groundY,hoverY,fromY,
        fromX:actor.x,phase:'entry',at:now,result:'miss',startAt:now};
    actor.assistRun = a;
    if (spec.entry==='water') emitWind('arc',center(actor),floor,direction,1,.7);
    game.teamAssists ??= {};
    game.teamAssists[side] = a;
    captureAssistStat(side,reserve.characterId,'assistCalls');
    if (spec.sweep || spec.zigzag) {
        beginAttack(a,enemy,now);
        emitWind('dust',center(actor),floor,direction,1.2,.65);
    }
    reserve.teamAssistReadyAt = Infinity;
    return true;
}

export function recordAssistImpact(attacker,target,damage,blocked) {
    const a = attacker?.assistRun;
    if (!a || a.phase!=='attack' || target!==game[rivalSide(attacker.teamAssistSide)]) return;
    if (damage>0 && !blocked) {
        if (a.result!=='hit') captureAssistStat(attacker.teamAssistSide,a.reserve.characterId,'assistHits');
        a.result='hit';
    }
    else if (blocked && a.result!=='hit') a.result='blocked';
}

function syncHealth(a) {
    if (a.spec.actor) return; // Guts tiene integridad propia y no comparte los PV de Wily.
    a.reserve.health = a.actor.health;
    a.reserve.recoverableHealth = a.actor.recoverableHealth;
}

function stop(a,phase,now) {
    a.phase=phase;
    a.at=now;
    a.actor.shieldRaised=false;
    a.actor.shieldUp=false;
    a.actor.absorbButtonHeld=false;
    a.actor.isIntroActive=false;
    a.actor.isSpinDashActive=false;
    a.actor.isDashing=false;
    a.actor.vx=0;
}

function retreat(a,now) {
    stop(a,'exit',now);
    a.exitX=a.actor.x;
    a.exitY=a.actor.y;
    a.exitEdge=a.direction>0 ? game.cameraX-a.actor.width-115 : game.cameraX+canvas.width+115;
    emitWind('dust',center(a.actor),a.actor.y+a.actor.height,-a.direction,.9,.5);
}

function hitMet(owner,rect) {
    const overlaps=(x,y)=>rect.x<x+32 && rect.x+rect.w>x-32 && rect.y<y && rect.y+rect.h>y-56;
    const met=owner.wilyMet;
    if (met && !met.hidden && overlaps(met.x,met.y)) {
        owner.wilyMet=null;
        emitWind('stormFx',met.x,met.y,1,.8,.8);
        return true;
    }
    const index=owner.mets?.findIndex(m=>m.phase!=='hide' && overlaps(m.x,owner.feetY)) ?? -1;
    if (index<0) return false;
    const [removed]=owner.mets.splice(index,1);
    emitWind('stormFx',removed.x,owner.feetY,1,.8,.8);
    return true;
}

export function hitTeamAssist(target,attacker,rect,damage,projectile=false,token=null) {
    const side = target===game.p1 ? 'p1' : 'p2';
    if (game[side]!==target || !attacker || attacker===target || attacker.teamAssistSide===side ||
        game.teamFighters?.[side]?.includes(attacker) || !(damage>0)) return false;
    if (hitEggmanSupport(target,attacker,rect,damage) || hitMet(target,rect)) return true;
    const a=game.teamAssists?.[side];
    if (!a || (a.phase==='exit' && a.result==='hit') || a.actor.health<=0) return false;
    const f=a.actor;
    if (a.spec.counter && (a.result==='hit' || f.grabConnected || f.grabTarget)) return false;
    if (rect.x+rect.w<=f.x || rect.x>=f.x+f.width ||
        rect.y+rect.h<=f.getCurrentY() || rect.y>=f.getCurrentY()+f.getCurrentHeight()) return false;
    const now=combatNow();
    const key=token ?? attacker;
    const last=hitBy.get(key);
    if (last?.assist===a && (token || now-last.now<180)) return false;
    hitBy.set(key,{assist:a,now});

    if (a.spec.shield && f.shieldRaised && (rect.x+rect.w/2-center(f))*a.direction>=-8 && f.characterId==='protoman') {
        a.shieldWear=(a.shieldWear??0)+damage;
        captureAssistStat(side,a.reserve.characterId,'assistBlocks');
        if (a.shieldWear>=12) {
            f.onShieldProjectileBlock?.(damage,now);
            stop(a,'hurt',now);
        }
        if (projectile) a.shieldBlockedProjectile=token;
        emitWind('arc',center(f),f.y+f.height*.7,a.direction,1,.7);
        return 'shield';
    }
    const hp=f.health;
    dealDamage(f,damage,{attacker,attackName:'Castigo de asistencia',projectile,impactX:rect.x+rect.w/2,wind:'balletFx'});
    syncHealth(a);
    if (f.health<hp) {
        stop(a,'hurt',now);
        f.hitstunUntil=Math.max(f.hitstunUntil??0,now+175);
        f.wasInAirFromKnockback=true;
        f.isGrounded=false;
        f.vx=(center(f)>=center(attacker)?1:-1)*4;
        f.vy=-4;
    } else if (a.spec.counter && f.kAction==='autoCounter') {
        a.at=now;
    }
    return true;
}

export function interceptTeamAssist(projectile,target) {
    if (!projectile.active || projectile.collisionDisabled) return false;
    const side=target===game.p1?'p1':'p2';
    const a=game.teamAssists?.[side];
    if (projectile.owner?.teamAssistSide===side || projectile.owner===target ||
        game.teamFighters?.[side]?.includes(projectile.owner)) return false;
    if (a?.phase==='attack' && a.actor.characterId==='silver' &&
        a.actor.interceptSilverShot(projectile,null,target)) {
        a.lastAbsorbedAt=combatNow();
        a.actor.releaseCaught();
        syncHealth(a);
        return true;
    }
    const {x,y,width:w,height:h}=projectile;
    const hit=hitTeamAssist(target,projectile.owner,{x,y,w,h},projectile.damage,true,projectile);
    if (hit && a?.shieldBlockedProjectile===projectile) {
        if (!projectile.returnsToOwner) projectile.active=false;
        else projectile.hitFighters?.add(target);
        return true;
    }
    return hit;
}

function introPose(a,progress) {
    const f=a.actor;
    if (f.characterId==='megaman-zero') {
        f.isIntroActive=true;
        f.entryAt=combatNow()-progress*420;
        return;
    }
    const count=f.getIntroFrames?.().length ?? 0;
    f.isIntroActive=count>0;
    f.introFrame=Math.min(count-1,Math.floor(progress*count));
}

function beginAttack(a,target,now) {
    const f=a.actor,{spec,direction}=a;
    stop(a,'attack',now);
    f.facingDirection=direction;
    f.facingLeft=direction<0;
    f.isGrounded=spec.entry!=='drop' || f.characterId==='silver';
    if (spec.counter) f.assistPhysicalCounter=true;
    if (spec.shield) {
        f.shieldRaised=true;
        if (f.characterId==='megaman-zero') f.shieldUp=f.shieldAvailable(now);
        if (f.controls.heavy && f.characterId==='protoman') f.keys[f.controls.heavy]=true;
    }
    if (!spec.delay && spec.start?.(f,target,direction)===false) stop(a,'recover',now);
}

function actorIsVisible(f) {
    return f.x+f.width>game.cameraX && f.x<game.cameraX+canvas.width && f.y+f.height>0;
}

export function tickTeamAssists() {
    const now=combatNow();
    for (const [side,a] of Object.entries(game.teamAssists??{})) {
        const f=a.actor,{spec,direction}=a,target=game[rivalSide(side)];
        const age=now-a.at;
        if (!target || target.health<=0 || game[side]!==a.active) {
            a.reserve.teamAssistReadyAt=now+1650;
            delete game.teamAssists[side];
            continue;
        }
        if (a.phase==='entry') {
            if (!a.entranceWind && actorIsVisible(f) && ['dash','fly','drop'].includes(spec.entry))
                {
                emitWind('arc',center(f),f.y+f.height*.7,direction,1.2,.45);
                a.entranceWind=true;
            }
            const p=clamp(age/(spec.entryMs??entranceDuration[spec.entry]),0,1);
            const drop=a.actor.characterId==='sonic';
            f.x=a.fromX+(a.x-a.fromX)*p;
            f.y=a.fromY+(a.hoverY-(drop?170:0)-a.fromY)*p;
            f.vx=f.x===a.fromX?0:direction*9;
            f.vy=spec.entry==='drop'?8:0;
            f.isGrounded=['dash','walk'].includes(spec.entry);
            f.isDashing=spec.entry==='dash'&&!spec.spin;
            if (spec.entry==='beam') introPose(a,p);
            if (f.characterId==='tails') f.pose={key:'fly',since:a.at,direction};
            if (spec.spin) {
                f.isSpinDashActive=true;
                f.spinDirection=direction;
                f.spinChargeLevel=1;
                if (!a.entryHit) {
                    const hp=target.health;
                    checkSpinDashCollision(f,target);
                    a.entryHit=target.health<hp || !f.isSpinDashActive;
                }
            }
            if (p<1) continue;
            stop(a,'prepare',now);
            emitWind('dust',center(f),f.y+f.height,direction,1.1,.7);
        } else if (a.phase==='prepare' && age>=(spec.prepare??90)) {
            beginAttack(a,target,now);
        } else if (a.phase==='attack') {
            if (f.characterId==='emerl' && !a.fired) { f.hasBuster=true; f.equipAt??=now; f.busterPoseUntil=now+420; }
            if (spec.delay && !a.fired && age>=spec.delay) {
                a.fired=true;
                f.shieldRaised=false;
                f.shieldUp=false;
                spec.start(f,target,direction);
            }
            if (spec.zigzag) {
                f.x+=direction*24;
                f.y=a.groundY-Math.abs(Math.sin(age/115))*85;
                f.isSpinDashActive=true; f.spinDirection=direction; f.spinChargeLevel=2;
                if (!a.entryHit) {
                    const hp=target.health;
                    checkSpinDashCollision(f,target);
                    a.entryHit=target.health<hp || !f.isSpinDashActive;
                }
                if (!actorIsVisible(f) && age>500) {
                    a.reserve.teamAssistReadyAt=now+1650;
                    delete game.teamAssists[side];
                }
                continue;
            } else if (spec.sweep) {
                f.x+=direction*14;
                a.x=center(f);
                hitGutsStampede(a,f,target);
                if (a.result==='hit' && a.grabX==null) a.grabX=a.x;
                if (a.grabX!=null && !a.released) {
                    const wall=direction>0 ? HIGHWAY_WALLS[1].x-target.width : HIGHWAY_WALLS[0].x;
                    const carryX=f.x+direction*f.width*.6;
                    const crashed=(carryX-wall)*direction>=0;
                    target.x=crashed?wall:carryX;
                    target.vx=0;
                    if (crashed || Math.abs(a.x-a.grabX)>=canvas.width/4) {
                        a.released=true;
                        target.vx=direction*10;
                        if (crashed) dealDamage(target,8,{attacker:f,attackName:'Estampida contra la pared',ignoreGuard:true,wind:'stormFx'});
                    }
                }
                if (!actorIsVisible(f) && age>500 && (a.grabX==null || a.released)) {
                    if (a.result==='hit') {
                        a.reserve.teamAssistReadyAt=now+1650;
                        delete game.teamAssists[side];
                    } else stop(a,'recover',now);
                    continue;
                }
            } else if (!(spec.shield && !a.fired)) {
                f.update(target.x,f);
                f.tryHit?.(target);
                if (f.characterId==='shadow') {
                    if (!a.comboStarted && !f.shadowTeleportPhase && f.isGrounded && !f.isBusy()) {
                        f.facingDirection=center(target)>=center(f)?1:-1;
                        f.startShadowChop();
                        if (f.shadowCombo) f.facingLocked=true;
                        if (f.shadowCombo) { a.comboStarted=true; f.shadowComboQueue=true; }
                    }
                    f.tryShadowComboHit(target);
                }
                if (f.characterId==='zero') checkZeroSaberCollision(f,target);
            }
            syncHealth(a);
            if (a.lastAbsorbedAt && now-a.lastAbsorbedAt<700 && age<4400) continue;
            if (age>=spec.duration && (!spec.busy?.(f) || age>=2100)) {
                if (a.result==='hit') retreat(a,now);
                else stop(a,'recover',now);
            }
        } else if (a.phase==='hurt') {
            f.x+=f.vx;
            f.vx*=.90;
            f.y=Math.min(a.groundY,f.y+f.vy);
            f.vy+=.55;
            if (age>=230 && now>=(f.hitstunUntil??0) && f.y>=a.groundY) retreat(a,now);
        } else if (a.phase==='recover' && age>=(spec.recovery??(a.result==='blocked'?240:320))) {
            retreat(a,now);
        } else if (a.phase==='exit') {
            const up=spec.exit==='up'||spec.entry==='beam';
            const p=clamp(age/(up?320:470),0,1);
            f.facingDirection=-direction;
            f.facingLeft=direction>0;
            if (up) {
                if (spec.entry==='beam') introPose(a,1-p);
                else f.y=a.exitY+(-f.height-100-a.exitY)*p;
            } else {
                f.x=a.exitX+(a.exitEdge-a.exitX)*p;
                f.vx=-direction*10;
                if (f.characterId==='tails') f.pose={key:'fly',since:a.at,direction:-direction};
            }
            if (p>=1) {
                f.assistRun=null;
                a.reserve.teamAssistReadyAt=now+1650;
                delete game.teamAssists[side];
            }
        }
    }
}

export function isStampedeCarrying(target) {
    return Object.values(game.teamAssists??{}).some(a=>a.spec.sweep && a.phase==='attack' &&
        a.grabX!=null && !a.released && target===game[rivalSide(a.actor.teamAssistSide)]);
}

export function drawTeamAssists() {
    for (const a of Object.values(game.teamAssists??{})) {
        const f=a.actor;
        if ((a.phase==='entry'||a.phase==='prepare') && a.spec.entry==='native') continue;
        if (a.spec.sweep && a.phase==='attack') {
            f.drawGutsAssist(Math.min(9,Math.floor((combatNow()-a.at)/52)),center(f)-game.cameraX,f.feetY,a.direction);
            continue;
        }
        const facing=a.phase==='exit'?-a.direction:f.characterId==='shadow'?f.facingDirection:a.direction;
        const opponentX=f.x+facing*160;
        withCharacterPalette(f.characterId,f.paletteIndex,()=>f.draw(opponentX));
    }
}
