import { balancedTeamSchedule, recordTeamMatch, topTeamLineups } from './team-tournament.js?v=portrait-fallback-1';
import { combatPortraitFiles } from './combat-hud.js?v=portrait-fallback-1';
import { game } from './state.js';
import { GAME_STATE } from './config.js';
import { combatNow, setSimulatedCombatTime } from './combat-clock.js';
import { TRIAL_TEAMS, activeRifts, riftWindow, RIFT_PERIOD, loadRiftProfiles, saveRiftProfiles, riftLevel, authenticateRiftProfile } from './rift-events.js';
import { createFighter, startBattle } from './battle.js?v=palette-system-1';
import { battleStages } from './battle-stages.js';
import { music } from './music.js';
import { addWinDamage, beginTournamentDamage, endTournamentDamage } from './tournament-damage.js';

const statsKey='svmm-tournament-results-v1';
const characterLabProgressKey='svmm-character-lab-progress-v1';
const TURN_SECONDS=99;
const SIM_SECONDS=28;
const TEAM_SIM_SECONDS=199;
const SIMULATION_STALL_TIMEOUT_MS=600000;
const CHARACTER_LAB_MATCH_TIMEOUT_MS=90000;
const IS_SIMULATION_LANE = new URLSearchParams(location.search).has('simulationLane');
let current, overlay;
let memoryProbe = null;

function beginMemoryProbe() {
    memoryProbe = {
        metric: 'performance.memory.usedJSHeapSize',
        available: Boolean(performance.memory && Number.isFinite(performance.memory.usedJSHeapSize)),
        samples: 0, totalBytes: 0, peakBytes: 0, lastSampleAt: 0
    };
}

export function sampleTournamentMemory(now = performance.now()) {
    if ((!current?.simulate && !current?.parallel) || !memoryProbe || now - memoryProbe.lastSampleAt < 500) return;
    memoryProbe.lastSampleAt = now;
    const bytes = performance.memory?.usedJSHeapSize;
    if (!Number.isFinite(bytes)) return;
    memoryProbe.samples++;
    memoryProbe.totalBytes += bytes;
    memoryProbe.peakBytes = Math.max(memoryProbe.peakBytes, bytes);
}

function finishMemoryProbe() {
    if (!memoryProbe) return null;
    const result = memoryProbe.available && memoryProbe.samples ? {
        metric: memoryProbe.metric,
        samples: memoryProbe.samples,
        averageMB: Math.round(memoryProbe.totalBytes / memoryProbe.samples / 10485.76) / 100,
        peakMB: Math.round(memoryProbe.peakBytes / 10485.76) / 100,
        scope: 'heap JavaScript informado por el documento principal mientras corren los iframes; el conteo de iframes depende del navegador y no incluye RAM total del proceso ni GPU'
    } : {
        metric: memoryProbe.metric, samples: memoryProbe.samples,
        available: false,
        reason: 'Este navegador no expone performance.memory; no se inventa una cifra.'
    };
    memoryProbe = null;
    return result;
}

function loadStats() {
    if (IS_SIMULATION_LANE) return {version:1,fighters:{},matchups:{},teams:{},completed:{singles:0,teams:0},recent:[]};
    try {
        const data=JSON.parse(localStorage.getItem(statsKey));
        if (data?.version===1) {
            const progress=JSON.parse(localStorage.getItem(characterLabProgressKey));
            const run=data.characterLabLatest?.[progress?.fighter];
            if(run&&run.startedAt===progress.startedAt&&progress.snapshot)run.lastCheckpoint=progress.snapshot;
            data.teamHistory ??= mergeTeamRanking({},data.teamLatest?.fighters);
            data.teamPodiums ??= [];
            if (data.teamLatest?.status==='complete') data.teamLastComplete=data.teamLatest;
            saveTeamPodium(data.teamPodiums,data.teamLatest);
            return data;
        }
    } catch {}
    return {version:1,fighters:{},matchups:{},teams:{},completed:{singles:0,teams:0},recent:[]};
}
let stats=loadStats();

function shuffle(values) {
    const result=[...values];
    for(let i=result.length-1;i>0;i--) {
        const j=Math.floor(Math.random()*(i+1));
        [result[i],result[j]]=[result[j],result[i]];
    }
    return result;
}
function poolList(){return [...game.characterSelection.chars];}
function keyOf(entry){return entry.roster.join(' + ');}
function randomRoster(size,pool){ return shuffle(pool).slice(0,size); }

function emptyRoundRobinReport() {
    return {fighters:{},matchups:{},teams:{},recent:[],completedBatches:0,tools:{},toolUses:{},mirrors:{},endings:{},winsByEnding:{},winDamage:{}};
}

const CPU_MOVE_CATALOG = {
    rock: ['buster','rock_concrete','rock_cutter','rock_claw','rock_fire','rock_leaf','rock_bomb','rock_snake','rush_coil','rush_coil_intercept'],
    knuckles: ['knuckles_miner','knuckles_grab','heavy','kick'], espio: ['espio_drill','espio_smoke','espio_tornado','espio_low_jab','espio_shuriken'],
    eggman: ['egg_buzzer','egg_motobug','egg_pawn_drill','egg_pawn_weapon','egg_pawn_bomb','egg_orbit','egg_low','egg_missile'],
    bass: ['bass_shot','bass_diagonal','bass_kick','bass_air_punch','bass_jet','treble','treble_bison'],
    sonic: ['sonic_barrage','sonic_jab','sonic_windmill','sonic_wave','sonic_rocket','sonic_eagle','sonic_homing'],
    shadow: ['teleport','chaos','magic','heavy','kick'], silver: ['silver_absorb','silver_reflect','silver_assist','silver_transform','silver_hover',
        'silver_air','silver_airDash','silver_grab','silver_shock','silver_upper','silver_jab','silver_medium','silver_push','silver_strongPush',
        'silver_orbit','silver_cast','silver_barrage','silver_catastrophe','silver_storm'],
    tails: ['tails_bomb','tails_dunk','tails_typhoon','tails_cannon','tails_upper','tails_flick','tails_cyclone','tails_hook','tails_iq200'],
    'metal-sonic': ['metal_air','metal_wave','metal_cannon','metal_diamond'], emerl: ['emerl_punch','emerl_roundhouse','emerl_upper','emerl_rocket','emerl_waveKick'],
    'megaman-zero': ['mmzero_buster','mmzero_saberAir','mmzero_saberA','mmzero_recoil','mmzero_chain','mmzero_cover_jump','mmzero_shield_advance'],
    x: ['buster','saber','heavy'], zero: ['buster','heavy'], protoman: ['buster','heavy']
};
const MOVE_LABELS = {approach:'Acercarse',guard:'Cubrirse',evade:'Esquivar',roam:'Reposicionarse',jab:'Golpe rápido',heavy:'Golpe fuerte',kick:'Patada',spin:'Giro',buster:'Disparo buster',saber:'Sable',teleport:'Teletransporte',magic:'Magia',chaos:'Chaos Control',rock_concrete:'Concrete',rock_cutter:'Rolling Cutter',rock_fire:'Fuego',rock_leaf:'Leaf Shield',rock_bomb:'Hyper Bomb',rock_snake:'Search Snake',espio_drill:'Trompo ninja',espio_smoke:'Corte entre humo',espio_tornado:'Tornado ninja',espio_low_jab:'Puño bajo',espio_shuriken:'Shuriken'};

function recordCharacterLab(a,b,winner,reason,damage,elapsed) {
    const fighter=current.characterLab;
    const statsFor=stats.characterLabs ??= {};
    const report=statsFor[fighter] ??= {version:1,fighter,completedRuns:0,matches:0,wins:0,losses:0,draws:0,
        attackAttempts:0,actions:{},damageByAttack:{},defense:{guardFrames:0,decisionFrames:0,blocks:0},opponents:{},recent:[]};
    const cpu=game.cpuAgentP1;
    const counts=cpu?.actionCounts ?? {};
    const opponent=b.roster[0];
    const result=winner==='draw'?'draw':winner==='p1'?'win':'loss';
    const attackActions=Object.entries(counts).filter(([name])=>!['approach','guard','evade','roam'].includes(name));
    const attackTotal=attackActions.reduce((sum,[,count])=>sum+count,0);
    report.attackAttempts+=attackTotal;
    for(const [name,count] of Object.entries(counts)) {
        const entry=report.actions[name] ??= {uses:0,label:MOVE_LABELS[name]??name};
        entry.uses+=count;
    }
    for(const name of CPU_MOVE_CATALOG[fighter]??[])report.actions[name]??={uses:0,label:MOVE_LABELS[name]??name};
    for(const [name,entry] of Object.entries(report.actions)) if(!['approach','guard','evade','roam'].includes(name))
        entry.percentOfAttacks=report.attackAttempts?Math.round(10000*entry.uses/report.attackAttempts)/100:0;
    const decisionFrames=cpu?.decisionFramesThisMatch ?? 0;
    const guardFrames=cpu?.guardFramesThisMatch ?? 0;
    report.defense.guardFrames+=guardFrames;
    report.defense.decisionFrames+=decisionFrames;
    report.defense.blocks+=cpu?.blocksThisMatch ?? 0;
    const attacks=damage?.p1?.attacks ?? [];
    const damageTotal=attacks.reduce((sum,hit)=>sum+hit.damage,0);
    for(const hit of attacks) {
        const entry=report.damageByAttack[hit.attack] ??= {hits:0,damage:0};
        entry.hits+=hit.hits;
        entry.damage=Math.round((entry.damage+hit.damage)*100)/100;
    }
    report.matches++;
    report[result==='win'?'wins':result==='loss'?'losses':'draws']++;
    const versus=report.opponents[opponent] ??= {wins:0,losses:0,draws:0,matches:0};
    versus[result==='win'?'wins':result==='loss'?'losses':'draws']++;
    versus.matches++;
    report.recent.push({opponent,result,reason,seconds:elapsed,damage:Math.round(damageTotal*100)/100,
        actions:{...counts},guard:{frames:guardFrames,decisionFrames,blocks:cpu?.blocksThisMatch??0},
        hits:attacks.map(({attack,damage,hits,category})=>({attack,damage,hits,category}))});
    report.recent=report.recent.slice(-100);
    const latest=stats.characterLabLatest ??= {};
    latest[fighter] ??= {fighter,startedAt:new Date().toISOString(),matches:0,opponents:{},actions:{},defense:{guardFrames:0,decisionFrames:0,blocks:0},recent:[]};
    const run=latest[fighter];run.matches++;
    const rival=run.opponents[opponent] ??= {wins:0,losses:0,draws:0};rival[result==='win'?'wins':result==='loss'?'losses':'draws']++;
    for(const [name,count] of Object.entries(counts))run.actions[name]=(run.actions[name]??0)+count;
    run.attackAttempts=(run.attackAttempts??0)+attackTotal;
    run.defense.guardFrames+=guardFrames;run.defense.decisionFrames+=decisionFrames;run.defense.blocks+=cpu?.blocksThisMatch??0;
    run.recent.push(report.recent.at(-1));
    current.characterLabPairsDone++;
    run.completedMatches=run.matches;
    run.activeCombat={status:'finished',blue:keyOf(a),red:keyOf(b),finishedAt:new Date().toISOString(),winner,result,reason};
    if(current.characterLabPairsDone===current.characterLabOpponents.length) {
        report.completedRuns++;
        Object.assign(run,{status:'complete',finishedAt:new Date().toISOString(),activeCombat:null});
        run.neverAttempted=(CPU_MOVE_CATALOG[fighter]??[]).filter(name=>!run.actions[name]);
        run.attackPercentages=Object.fromEntries(Object.entries(run.actions)
            .filter(([name])=>!['approach','guard','evade','roam'].includes(name))
            .map(([name,uses])=>[name,run.attackAttempts?Math.round(10000*uses/run.attackAttempts)/100:0]));
        run.guardTimePercent=run.defense.decisionFrames?
            Math.round(10000*run.defense.guardFrames/run.defense.decisionFrames)/100:0;
    }
    report.cpuStrategyMoveCatalog=[...(CPU_MOVE_CATALOG[fighter]??[])];
    report.neverAttempted= report.cpuStrategyMoveCatalog.filter(name=>!report.actions[name]?.uses);
}

function beginRoundRobinRun(options) {
    if(IS_SIMULATION_LANE || !['roundRobin','characterLab'].includes(options.kind)) return;
    const roster=[...options.roster];
    const rosterSize=roster.length;
    const expectedMatches=options.characterLab?Math.max(0,rosterSize-1):(options.total||1)*(options.uniquePairs?rosterSize*(rosterSize-1)/2:
        options.mirrors?rosterSize*rosterSize:rosterSize*(rosterSize-1));
    if(options.characterLab) {
        stats.characterLabs ??= {};
        stats.characterLabLatest ??= {};
        const fighter=options.characterLab;
        stats.characterLabLatest[fighter]={fighter,startedAt:new Date().toISOString(),status:'in-progress',
            expectedMatches,completedMatches:0,skippedMatches:0,skippedOpponents:[],matches:0,opponents:{},activeCombat:null,
            actions:Object.fromEntries((CPU_MOVE_CATALOG[fighter]??[]).map(name=>[name,0])),
            defense:{guardFrames:0,decisionFrames:0,blocks:0},recent:[]};
        stats.characterLabs[fighter] ??= {version:1,fighter,completedRuns:0,matches:0,wins:0,losses:0,draws:0,
            attackAttempts:0,actions:{},damageByAttack:{},defense:{guardFrames:0,decisionFrames:0,blocks:0},opponents:{},recent:[]};
        delete stats.lastSimulationError;
        persist();
        return;
    }
    stats.roundRobinLatest=emptyRoundRobinReport();
    stats.roundRobinLatest.run={
        roster, mirrors:Boolean(options.mirrors), uniquePairs:Boolean(options.uniquePairs),
        unlimitedTime:Boolean(options.unlimitedTime), repetitions:options.total||1,
        concurrency:options.concurrency||1, expectedMatches, completedMatches:0, skippedMatches:0,
        status:'in-progress', startedAt:new Date().toISOString()
    };
    delete stats.lastSimulationError;
    persist();
}

export function buildBracket(entries) {
    const size=2**Math.ceil(Math.log2(entries.length));
    const playIns=entries.length-size/2;
    let pairs=[],idx=0;
    for(let i=0;i<size/2;i++) {
        const needPair=Math.floor((i+1)*playIns/(size/2))>Math.floor(i*playIns/(size/2));
        pairs.push([entries[idx++],needPair?entries[idx++]:null]);
    }
    return pairs;
}
function createEntries(state) {
    const pool=poolList();
    const player=state.playerRoster;
    if(state.kind==='roster') return shuffle(pool).map(id=>({roster:[id],human:player?.[0]===id}));
    const poolWithoutPlayer=player?pool.filter(id=>!player.includes(id)):pool;
    let singles=[];
    if(state.teamSize===1) {
        while(singles.length<state.size) singles.push(...shuffle(poolWithoutPlayer));
    }
    return shuffle(Array.from({length:state.size},(_,i)=>{
        if(i===0&&player) return {roster:player,human:true};
        const source=poolWithoutPlayer.length>=state.teamSize?poolWithoutPlayer:pool;
        return {roster:state.teamSize===1?[singles.pop()]:randomRoster(state.teamSize,source),human:false};
    }));
}
function newBracket() {
    current.round=1;
    current.pairs=buildBracket(createEntries(current));
    current.advancers=[];
    current.bracketMatch=0;
}
function persist() {
    if (IS_SIMULATION_LANE) return;
    try { localStorage.setItem(statsKey,JSON.stringify(stats)); }
    catch { if(current) current.storageFailed=true; }
}
export function sampleCharacterLabCombat() {
    if(current?.kind!=='characterLab'||!current.activePair||IS_SIMULATION_LANE)return;
    const now=combatNow();
    if(now-(current.lastCharacterLabCheckpointAt??0)<1000)return;
    current.lastCharacterLabCheckpointAt=now;
    const run=stats.characterLabLatest?.[current.characterLab];
    if(!run)return;
    const snapshot=fighter=>({character:fighter?.characterId,state:fighter?.state,
        health:Math.round((fighter?.health??0)*100)/100,x:Math.round(fighter?.x??0),y:Math.round(fighter?.y??0)});
    run.lastCheckpoint={at:new Date().toISOString(),elapsedSeconds:Math.floor((now-current.matchAt)/1000),
        blue:snapshot(game.p1),red:snapshot(game.p2),
        blueActions:{...(game.cpuAgentP1?.actionCounts??{})},redActions:{...(game.cpuAgentP2?.actionCounts??{})},
        projectiles:game.projectiles?.length??0,bassBullets:game.bassBullets?.length??0};
    try { localStorage.setItem(characterLabProgressKey,JSON.stringify({
        fighter:current.characterLab,startedAt:run.startedAt,snapshot:run.lastCheckpoint
    })); } catch {}
}
function record(a,b,winner,reason) {
    const aKey=keyOf(a),bKey=keyOf(b);
    const elapsed=Math.round((combatNow()-current.matchAt)/1000);
    const defeated=winner==='p1'?game.p2:game.p1;
    const damage=endTournamentDamage(winner,reason,defeated);
    if (current.teamReport) recordTeamMatch(current.teamReport,[a,b],winner,reason,elapsed,damage,game.teamFighters);
    if(a.human||b.human) return;
    if(current.kind==='characterLab') {
        recordCharacterLab(a,b,winner,reason,damage,elapsed);
        persist();
        return;
    }
    const isLab = current.kind==='roundRobin';
    const report = isLab
        ? stats.roundRobin ??= {fighters:{},matchups:{},teams:{},recent:[],completedBatches:0,tools:{},mirrors:{}}
        : stats;
    const reports=isLab
        ? [report,...(!IS_SIMULATION_LANE&&stats.roundRobinLatest?[stats.roundRobinLatest]:[])]
        : [report];
    const tools = {p1:game.cpuAgentP1?.actionCounts ?? {},p2:game.cpuAgentP2?.actionCounts ?? {}};
    if (isLab) damage.cpuActions = tools;
    const tally=winner==='draw'?null:winner==='p1'?aKey:bKey;
    for(const targetReport of reports) {
      if (isLab) {
        const endings = targetReport.endings ??= {};
        endings[reason]=(endings[reason]??0)+1;
        for (const [side,id] of [['p1',aKey],['p2',bKey]]) {
            const counts = targetReport.tools[id] ??= {};
            for (const [action,total] of Object.entries(tools[side])) counts[action]=(counts[action]??0)+total;
            const uses = (targetReport.toolUses ??= {})[id] ??= {};
            for (const [tool,total] of Object.entries(damage[side].toolUses)) uses[tool]=(uses[tool]??0)+total;
        }
        if (aKey===bKey) {
            const mirror=targetReport.mirrors[aKey]??={blueWins:0,redWins:0,draws:0,lowDamage:0};
            mirror[winner==='draw'?'draws':winner==='p1'?'blueWins':'redWins']++;
            const totalDamage=[...damage.p1.attacks,...damage.p2.attacks].reduce((sum,hit)=>sum+hit.damage,0);
            if (reason==='time' && totalDamage<15) mirror.lowDamage++;
        }
      }
      if(current.teamSize===1 && tally!==null && (reason==='ko'||reason==='time')) {
        const endingsByFighter=targetReport.winsByEnding??={};
        const row=endingsByFighter[tally]??={ko:0,time:0};
        row[reason]=(row[reason]??0)+1;
      }
      const table=current.teamSize===1?targetReport.fighters:targetReport.teams;
      for(const [side,id] of isLab && aKey===bKey?[]:[['p1',aKey],['p2',bKey]]) {
        const row=table[id]??={wins:0,losses:0,draws:0};
        row[tally===null?'draws':winner===side?'wins':'losses']++;
      }
      if(current.teamSize===1 && (!isLab || aKey!==bKey)) {
        for(const [actor,enemy,side] of [[aKey,bKey,'p1'],[bKey,aKey,'p2']]) {
            const row=targetReport.matchups[actor]??={};
            const entry=row[enemy]??={wins:0,losses:0,draws:0};
            entry[tally===null?'draws':winner===side?'wins':'losses']++;
        }
      }
      if (damage && tally !== null && current.teamSize===1 && (!isLab || aKey!==bKey)) {
        const byFighter = targetReport.winDamage ??= {};
        const row = byFighter[tally] ??= {
            trackedWins: 0, winsWithoutLeadingCategory: 0, winsLedBy: {}, attacks: {}, finishingAttacks: {}
        };
        addWinDamage(row, damage[winner].attacks, damage.finishingHit);
      }
      targetReport.recent.push({blue:aKey,red:bKey,winner:tally,winnerSide:winner,reason,seconds:elapsed,damage});
      if(targetReport.recent.length>(isLab?60:150))targetReport.recent.shift();
    }
    if(isLab && stats.roundRobinLatest?.run) stats.roundRobinLatest.run.completedMatches++;
    persist();
}
function showStatus() {
    if(!overlay || !current)return;
    const {status,next,bracket}=overlay;
    const isLab=current.kind==='roundRobin';
    if (current.rift) {
        status.textContent=current.rift.title+' · '+(current.matches+1)+'/'+current.pairs.length+' · '+riftAssistLabel(current);
        next.hidden=true;
        return;
    }
    const isCharacterLab=current.kind==='characterLab';
    status.textContent=(isCharacterLab?`Análisis de ${fighterLabel(current.characterLab)} · ${current.matches}/${current.characterLabOpponents.length} rivales`
        :current.kind==='teamSchedule'? 'Torneo 3v3 · '+current.matches+'/'+current.pairs.length+' combates'
        :isLab?'Todos contra todos · '+current.matches+'/'+(current.pairs.length*current.total)+' combates'
        :current.kind==='trialSix'?'Cuadro de seis equipos · '+trialPhaseName(current.trial.phase)
        :'Torneo '+(current.finished+1)+'/'+current.total+' · ronda '+current.round
        +' · '+current.matches+' combates')
        +(current.activePair?' · '+current.activePair.map(keyOf).join(' vs. '):'')
        +(current.storageFailed?' · Sesión sin guardar':'');
    next.hidden=!current.waiting;
    if (!isLab) bracket.textContent=current.pairs.map(([a,b])=>b?keyOf(a)+' vs. '+keyOf(b):keyOf(a)+' · pasa de ronda').join('\n')
        || 'Último cruce de la ronda';
}
function skipCharacterLabCombat(reason='manual') {
    if(current?.kind!=='characterLab'||!current.activePair)return false;
    window.clearTimeout(current.matchTimeoutId);
    const pair=current.activePair;
    const opponent=pair[1].roster[0];
    const run=stats.characterLabLatest?.[current.characterLab];
    if(run) {
        run.skippedMatches=(run.skippedMatches??0)+1;
        run.skippedOpponents??=[];
        run.skippedOpponents.push({opponent,reason,skippedAt:new Date().toISOString(),
            elapsedSeconds:Math.floor((combatNow()-current.matchAt)/1000),lastCheckpoint:run.lastCheckpoint??null});
        run.activeCombat={status:'skipped',blue:keyOf(pair[0]),red:keyOf(pair[1]),reason,skippedAt:new Date().toISOString()};
        persist();
    }
    endTournamentDamage();
    current.activePair=null;
    current.matches++;
    if(current.matches>=current.characterLabOpponents.length) {
        finish(`Análisis de ${fighterLabel(current.characterLab)} terminado · combate omitido`);
    } else launch(current.pairs[current.matches]);
    return true;
}
function skipTeamScheduleCombat(reason='manual', error=null) {
    if (current?.kind!=='teamSchedule' || !current.activePair) return false;
    const report=current.teamReport;
    (report.skippedMatches ??= []).push({
        match:current.matches+1, reason, rosters:current.activePair.map(entry=>entry.roster),
        activeFighters:[game.p1?.characterId,game.p2?.characterId],
        assists:Object.values(game.teamAssists??{}).map(assist=>({
            fighter:assist.reserve.characterId, phase:assist.phase
        })),
        elapsedSeconds:current.matchAt==null?0:Math.max(0,Math.floor((combatNow()-current.matchAt)/1000)),
        ...(error?{error}:{})
    });
    endTournamentDamage();
    current.activePair=null;
    current.matches++;
    if (current.matches>=current.pairs.length) finish('Torneo 3v3 terminado con combates omitidos');
    else queueMicrotask(()=>{if (current?.teamReport===report && !current.activePair) launch(current.pairs[current.matches]);});
    return true;
}

function launch([first,second],swap=false) {
    const pair=swap?[second,first]:[first,second];
    current.activePair=pair;
    current.matchAt=null;
    current.waiting=false;
    current.lastCharacterLabCheckpointAt=combatNow();
    window.clearTimeout(current.matchTimeoutId);
    if(current.kind==='characterLab') {
        const latest=stats.characterLabLatest?.[current.characterLab];
        if(latest) {
            latest.status='in-progress';
            latest.activeCombat={status:'in-progress',blue:keyOf(pair[0]),red:keyOf(pair[1]),
                match:current.matches+1,startedAt:new Date().toISOString()};
            persist();
        }
    }
    game.battleStage=battleStages.find(stage=>stage.id===current.rift?.stage)??battleStages[0];
    game.mode=current.teamSize===3?'team':'cpu';
    game.controlOverrides={p1:!pair[0].human,p2:!pair[1].human};
    const seconds=current.teamSize===3?(current.teamSeconds??TEAM_SIM_SECONDS):SIM_SECONDS;
    game.tournamentSeconds=current.simulate?(current.unlimitedTime?null:seconds):TURN_SECONDS;
    try {
        startBattle({rosters:pair.map(entry=>entry.roster),isolateCpu:current.simulate,paletteRosters:current.rift?[pair[0].roster.map(()=>0),pair[1].roster.map(()=>1)]:undefined});
        if (current.rift) setupRiftFight(current);
        if (current.teamReport || current.rift || pair.every(entry=>!entry.human))
            beginTournamentDamage(game.teamFighters ?? {p1:[game.p1],p2:[game.p2]});
    } catch (error) {
        interruptTournamentSimulation(error,true);
        return;
    }
    if(current.simulate) {
        for(const fighter of [game.p1,game.p2]) {
            fighter.isIntroActive=false;fighter.introDone=true;
            if(fighter.state==='intro') fighter.setState?.('idle');
        }
        game.countdown={phase:'go',phaseStartedAt:combatNow()};
    } else music.play(game.battleStage.track);
    current.matchAt=combatNow();
    if(current.kind==='characterLab') current.matchTimeoutId=window.setTimeout(()=>skipCharacterLabCombat('timeout'),CHARACTER_LAB_MATCH_TIMEOUT_MS);
    showStatus();
    if(IS_SIMULATION_LANE&&window.parent!==window) window.parent.postMessage({
        type:'svmm-simulation-combat-state',laneId:current.laneId,state:'in-progress',
        blue:keyOf(pair[0]),red:keyOf(pair[1]),match:current.matches+1
    },location.origin);
}
function advance() {
    if(!current || current.activePair)return;
    while(current.pairs.length) {
        const pair=current.pairs.shift();
        if(pair[1]) { launch(pair,pair[1].human || !pair[0].human&&Math.random()<.5); return; }
        current.advancers.push(pair[0]);
    }
    if(current.advancers.length===1) {
        const champion=current.advancers[0];
        if(current.simulate) {
            stats.completed[current.teamSize===1?'singles':'teams']++;
            const table=current.teamSize===1?stats.fighters:stats.teams;
            const row=table[keyOf(champion)]??={wins:0,losses:0,draws:0};
            row.titles=(row.titles||0)+1;
            persist();
        }
        current.finished++;
        if(current.finished>=current.total) {finish('Campeón: '+keyOf(champion));return;}
        newBracket();
        advance();
        return;
    }
    current.pairs=buildBracket(current.advancers);
    current.advancers=[];
    current.round++;
    advance();
}
export function tournamentResult(winner,reason) {
    if(!current?.activePair)return false;
    window.clearTimeout(current.matchTimeoutId);
    const pair=current.activePair;
    if (current.rift) { finishRiftFight(winner); return true; }
    record(...pair,winner,reason);
    current.matches++;
    if(IS_SIMULATION_LANE&&window.parent!==window) window.parent.postMessage({
        type:'svmm-simulation-combat-state',laneId:current.laneId,state:'finished',
        blue:keyOf(pair[0]),red:keyOf(pair[1]),match:current.matches,winner,reason
    },location.origin);
    if (current.kind==='characterLab') {
        if(current.matches>=current.characterLabOpponents.length) {
            persist();
            finish(`Análisis de ${fighterLabel(current.characterLab)} completo`);
        } else launch(current.pairs[current.matches]);
        return true;
    }
    if (current.kind==='roundRobin') {
        if (IS_SIMULATION_LANE && window.parent !== window) {
            window.parent.postMessage({type:'svmm-simulation-progress',laneId:current.laneId,
                matches:current.matches,total:current.pairs.length*current.total},location.origin);
        }
        if(current.matches===current.pairs.length*current.total) {
            stats.roundRobin.completedBatches++;
            if(!IS_SIMULATION_LANE&&stats.roundRobinLatest) {
                stats.roundRobinLatest.completedBatches=1;
                Object.assign(stats.roundRobinLatest.run,{completedMatches:current.matches,status:'complete',finishedAt:new Date().toISOString()});
            }
            persist();
            finish('Todos contra todos completo');
        } else launch(current.pairs[current.matches%current.pairs.length]);
        return true;
    }
    if (current.kind==='trialSix') { advanceTrialSix(pair,winner); return true; }
    if (current.kind==='teamSchedule') {
        if (current.matches>=current.pairs.length) finish('Torneo 3v3 completo');
        else launch(current.pairs[current.matches]);
        return true;
    }
    if(winner==='draw' && !current.replaying) {
        current.replaying=true; launch(pair,true); return true;
    }
    // Both draws are kept in the statistics. This only selects the advancing entry.
    const idx=winner==='draw'?Number(Math.random()<.5):winner==='p2'?1:0;
    current.advancers.push(pair[idx]);
    current.activePair=null;
    current.replaying=false;
    if(current.simulate) advance();
    else {
        current.waiting=true;
        game.gameState=GAME_STATE.MODE;
        showStatus();
    }
    return true;
}

export function skipCurrentSimulationCombat() {
    if(!IS_SIMULATION_LANE||!current?.simulate||!current.activePair||!current.uniquePairs)return false;
    const pair=current.activePair;
    const match=current.matches+1;
    endTournamentDamage();
    current.activePair=null;
    current.matches++;
    window.parent.postMessage({type:'svmm-simulation-combat-state',laneId:current.laneId,
        state:'skipped',blue:keyOf(pair[0]),red:keyOf(pair[1]),match},location.origin);
    window.parent.postMessage({type:'svmm-simulation-progress',laneId:current.laneId,
        matches:current.matches,total:current.pairs.length*current.total,skipped:true},location.origin);
    if(current.matches>=current.pairs.length*current.total) {
        persist();
        finish('Todos contra todos completo');
    } else launch(current.pairs[current.matches%current.pairs.length]);
    return true;
}
function finish(message) {
    const done=current;
    window.clearTimeout(done?.matchTimeoutId);
    if (done?.simulate) {
        if(done.kind==='roundRobin'&&stats.roundRobinLatest?.run?.status==='in-progress') {
            const expected=done.pairs.length*done.total;
            Object.assign(stats.roundRobinLatest.run,{completedMatches:done.matches,
                status:done.matches>=expected?'complete':'interrupted',finishedAt:new Date().toISOString()});
            stats.roundRobinLatest.completedBatches=done.matches>=expected?1:0;
        }
        const measurement = finishMemoryProbe();
        stats.lastSimulationMemory = {
            concurrency: done.parallel ? 2 : 1,
            matches: done.matches,
            measurement
        };
        if (measurement?.averageMB != null) {
            const aggregate = stats.simulationMemoryAggregate ??= { runs: 0, samples: 0, totalAverageMB: 0, peakMB: 0 };
            aggregate.runs++;
            aggregate.samples += measurement.samples;
            aggregate.totalAverageMB += measurement.averageMB;
            aggregate.peakMB = Math.max(aggregate.peakMB, measurement.peakMB);
            aggregate.averageMB = Math.round(aggregate.totalAverageMB / aggregate.runs * 100) / 100;
        }
        if(stats.roundRobinLatest?.run) stats.roundRobinLatest.run.memory=measurement;
        persist();
    }
    if (done?.teamReport) {
        const report=done.teamReport;
        report.finishedAt=new Date().toISOString();
        report.status=report.error?'error':done.kind==='trialSix'
            ? (done.finished?'complete':'interrupted') : done.kind==='teamSchedule'
            ? (done.matches===done.pairs.length?(report.skippedMatches?.length?'complete-with-skips':'complete'):'interrupted')
            : (done.finished>=done.total?'complete':'interrupted');
        stats.teamHistory=mergeTeamRanking(stats.teamHistory??{},report.fighters);
        stats.teamLatest=report;
        if (report.status==='complete') stats.teamLastComplete=report;
        saveTeamPodium(stats.teamPodiums??=[],report);
        persist();
    }
    if(done?.kind==='characterLab'&&done.characterLab) {
        const latest=stats.characterLabLatest?.[done.characterLab];
        if(latest) Object.assign(latest,{status:latest.error?'error':done.matches>=done.characterLabOpponents.length
            ? latest.skippedMatches?'complete-with-skips':'complete' : 'interrupted',
            completedMatches:latest.matches??0,finishedAt:new Date().toISOString(),
            activeCombat:latest.activeCombat?.status==='in-progress'
                ? {...latest.activeCombat,status:'interrupted',interruptedAt:new Date().toISOString(),reason:message}
                : latest.activeCombat});
        persist();
    }
    if (IS_SIMULATION_LANE && window.parent !== window) {
        current=null;
        endTournamentDamage();
        setSimulatedCombatTime(null);
        game.tournamentSeconds=null;game.isolateCpu=false;game.controlOverrides=null;
        game.quietSimulation=false;game.gameState=GAME_STATE.MODE;
        if(overlay) {overlay.box.remove();overlay=null;}
        window.parent.postMessage({type:'svmm-simulation-lane-finished',laneId:done?.laneId,
            report:stats.roundRobin ?? null,matches:done?.matches ?? 0,
            error:stats.lastSimulationError ?? null,
            memory:stats.lastSimulationMemory?.measurement ?? null},location.origin);
        return;
    }
    if(done?.parallel) {
        window.removeEventListener('message',done.laneMessageHandler);
        window.clearTimeout(done.startTimeout);window.clearTimeout(done.stopFallback);
        window.clearInterval(done.memoryStatusTimer);
        current=null;
        endTournamentDamage();
        setSimulatedCombatTime(null);
        game.tournamentSeconds=null;game.isolateCpu=false;game.controlOverrides=null;
        game.quietSimulation=false;game.gameState=GAME_STATE.MODE;
        if(overlay) {overlay.box.remove();overlay=null;}
        music.stop();
        showReport(message+' · '+done.matches+' combates',true);
        return;
    }
    current=null;
    endTournamentDamage();
    setSimulatedCombatTime(null);
    game.tournamentSeconds=null;
    game.isolateCpu=false;
    game.controlOverrides=null;
    game.quietSimulation=false;
    game.riftGuest=null;
    game.gameState=GAME_STATE.MODE;
    if(overlay) {overlay.box.remove();overlay=null;}
    music.stop();
    showReport(message+(done?.simulate?' · '+done.matches+' combates':''),done?.kind==='roundRobin',done?.kind==='characterLab'?done.characterLab:null,Boolean(done?.teamReport));
}

export function tournamentSimulationActive(){return Boolean(current?.simulate);}
export function tournamentSimulationPaused(){return Boolean(current?.paused);}
export function tournamentRunning(){return Boolean(current);}
export function tournamentWaiting(){return Boolean(current?.waiting);}
export function cancelTournament(){
    if(!current)return;
    if(current.parallel) {
        current.stopRequested=true;
        if(current.status)current.status.textContent='Deteniendo ambos combates…';
        for(const frame of current.frames ?? [])frame.contentWindow?.postMessage({type:'svmm-simulation-stop'},location.origin);
        return;
    }
    finish('Torneo detenido');
}
export function skipCurrentCharacterLabCombat() { return skipCharacterLabCombat('manual'); }
export function interruptTournamentSimulation(error,force=false){
    if(!current || (!current.simulate && !force)) return;
    const [blue,red]=current.activePair?.map(keyOf) ?? [];
    stats.lastSimulationError={
        format:current.kind, match:current.matches+1, blue, red,
        message:error instanceof Error?error.message:String(error),
        ...(error instanceof Error&&error.stack?{stack:error.stack}:{}),
        ...(error instanceof Error&&error.cause?{cause:String(error.cause)}:{})
    };
    if (skipTeamScheduleCombat('error',stats.lastSimulationError)) return;
    if (current.teamReport) current.teamReport.error=stats.lastSimulationError;
    if(current.kind==='characterLab') {
        const latest=stats.characterLabLatest?.[current.characterLab];
        if(latest) {
            latest.status='error';latest.error=stats.lastSimulationError;
            latest.completedMatches=current.matches;
            latest.activeCombat={status:'error',blue,red,match:current.matches+1,
                error:stats.lastSimulationError,failedAt:new Date().toISOString()};
        }
    }
    if(stats.roundRobinLatest?.run) Object.assign(stats.roundRobinLatest.run,{
        completedMatches:current.matches,status:'interrupted',finishedAt:new Date().toISOString(),error:stats.lastSimulationError
    });
    persist();
    finish('Simulación detenida en el combate '+(current.matches+1)+
        (blue&&red?' · '+blue+' vs. '+red:''));
}
export function startTournament(options) {
    if(current)return;
    beginRoundRobinRun(options);
    if(options.kind==='roundRobin'&&options.concurrency===2&&!IS_SIMULATION_LANE) {
        startParallelRoundRobin(options);
        return;
    }
    current={...options,finished:0,matches:0};
    if (current.teamSize===3 && !current.rift) {
        current.teamReport={version:1, mode:options.teamMode??options.kind, seed:options.seed??null,
            roundSeconds:options.simulate?(options.teamSeconds??TEAM_SIM_SECONDS):TURN_SECONDS,
            startedAt:new Date().toISOString(), status:'in-progress', fighters:{},lineups:{},matches:[],intactWins:[]};
    }
    if(current.simulate) { setSimulatedCombatTime(combatNow()); beginMemoryProbe(); }
    const box=document.createElement('aside');
    box.className='tournament-status';
    const status=document.createElement('span');
    const next=document.createElement('button');next.textContent='Continuar';next.onclick=advance;
    const stop=document.createElement('button');stop.textContent='Detener';stop.onclick=cancelTournament;
    const details=document.createElement('details'),summary=document.createElement('summary'),bracket=document.createElement('pre');
    summary.textContent='Cuadro de esta ronda';details.append(summary,bracket);
    box.append(status,next,stop,details);document.body.append(box);
    overlay={box,status,next,bracket};
    if (options.kind==='trialSix') {
        current.pairs=options.pairs;
        current.trial={phase:'opening',winners:[],losers:[],history:[]};
        current.teamReport.bracket=current.trial.history;
        details.hidden=true;
        box.insertBefore(button('Ver cuadro',()=>showTrialBracket(current.trial)),stop);
        launch(current.pairs.shift());
        return;
    }
    if (options.rift) {
        current.pairs=options.pairs;
        current.riftParticipants=new Set(options.rift.team.slice(0,1));
        details.hidden=true;
        launch(current.pairs[0]);
        return;
    }
    if (options.kind==='teamSchedule') {
        current.pairs=options.pairs;
        if (options.rescue) current.teamReport.rescue=options.rescue;
        current.teamReport.schedule=options.pairs.map(pair=>pair.map(entry=>entry.roster));
        game.quietSimulation=false;
        box.insertBefore(button('Omitir pelea',()=>skipTeamScheduleCombat()),stop);
        music.stop();
        details.hidden=true;
        launch(current.pairs[0]);
        return;
    }
    if (options.kind==='roundRobin'||options.kind==='characterLab') {
        // El análisis individual debe dibujar: varias animaciones y estados de
        // ataque avanzan desde draw(), y en modo silencioso quedaban congelados.
        game.quietSimulation=options.kind==='characterLab'?false:!IS_SIMULATION_LANE;
        music.stop();
        const pause=button('Pausar',()=>{
            current.paused=!current.paused;
            pause.textContent=current.paused?'Reanudar':'Pausar';
        });
        box.insertBefore(pause,stop);
        if(options.kind==='characterLab') {
            const skip=button('Omitir pelea',()=>skipCharacterLabCombat('manual'));
            box.insertBefore(skip,stop);
        }
        const entries=options.roster.map(id=>({roster:[id]}));
        if(options.characterLab) {
            current.characterLab=options.characterLab;
            current.characterLabPairsDone=0;
            current.characterLabOpponents=options.roster.filter(id=>id!==options.characterLab);
            current.pairs=current.characterLabOpponents.map(id=>[
                {roster:[options.characterLab]},{roster:[id]}]);
        } else current.pairs=options.lanePairs
            ? options.lanePairs.map(([a,b])=>[{roster:[a]},{roster:[b]}])
            : current.uniquePairs?entries.flatMap((a,i)=>entries.slice(i+1).map(b=>[a,b]))
            : entries.flatMap((a,i)=>entries.slice(i).flatMap(b=>a===b?
                options.mirrors?[[a,b]]:[]:[[a,b],[b,a]]));
        details.hidden=true;
        if(current.pairs.length) launch(current.pairs[0]);
        else finish('Carril sin combates');
    } else {
        newBracket();
        advance();
    }
}

function mergeObjectCounts(target,source) {
    for(const [key,value] of Object.entries(source ?? {})) {
        if(key==='recent' && Array.isArray(value)) {
            target.recent=[...(target.recent ?? []),...value].slice(-60);
        } else if(Number.isFinite(value)) {
            if(key!=='completedBatches') target[key]=(target[key] ?? 0)+value;
        } else if(value && typeof value==='object' && !Array.isArray(value)) {
            target[key] ??= {};
            mergeObjectCounts(target[key],value);
        } else if(!(key in target)) target[key]=value;
    }
}

function startParallelRoundRobin(options) {
    const matches=[];
    for(let repeat=0;repeat<options.total;repeat++) {
        for(let i=0;i<options.roster.length;i++) {
            for(let j=options.uniquePairs?i+1:options.mirrors?i:i+1;j<options.roster.length;j++) {
                if(i===j) matches.push([options.roster[i],options.roster[i]]);
                else if(options.uniquePairs) matches.push([options.roster[i],options.roster[j]]);
                else matches.push([options.roster[i],options.roster[j]],[options.roster[j],options.roster[i]]);
            }
        }
    }
    const lanePairs=[[],[]];
    matches.forEach((pair,index)=>lanePairs[index%2].push(pair));
    const previousBatches=stats.roundRobin?.completedBatches ?? 0;
    current={...options,kind:'roundRobin',simulate:false,parallel:true,matches:0,totalMatches:matches.length,
        previousBatches,laneDone:[false,false],laneMatches:[0,0],laneSkipped:[0,0],laneReports:[null,null],frames:[]};
    if(stats.roundRobinLatest?.run) stats.roundRobinLatest.run.lanes=lanePairs.map((pairs,index)=>({
        lane:index+1,expectedMatches:pairs.length,completedMatches:0,skippedMatches:0,status:'starting'
    }));
    beginMemoryProbe();
    const box=document.createElement('aside');box.className='tournament-status tournament-parallel';
    const status=document.createElement('span');status.textContent=options.uniquePairs?
        'Preparando cruces únicos en dos pantallas…':'Preparando los dos combates…';
    const stop=button('Detener',()=>{
        if(!current?.parallel)return;
        current.stopRequested=true;status.textContent='Deteniendo ambos combates…';
        for(const frame of current.frames) frame.contentWindow?.postMessage({type:'svmm-simulation-stop'},location.origin);
    });
    const lanes=document.createElement('div');lanes.className='simulation-lanes';
    const frames=lanePairs.map((pairs,index)=>{
        const panel=document.createElement('section');panel.className='simulation-lane';
        const title=document.createElement('strong');title.textContent='Combate '+(index+1)+' · 0/'+pairs.length;
        const frame=document.createElement('iframe');frame.title='Simulación de combate '+(index+1);
        frame.src='simulation-lane.html?simulationLane&lane='+index;
        const skip=button('Omitir combate',()=>frame.contentWindow?.postMessage({type:'svmm-simulation-skip-combat',laneId:index},location.origin));
        skip.disabled=true;
        frame.addEventListener('error',()=>onLaneFinished(index,null,0),{once:true});
        panel.append(title,frame,skip);lanes.append(panel);
        return {frame,title,pairs,skip};
    });
    current.frames=frames.map(entry=>entry.frame);current.status=status;
    box.append(status,stop,lanes);document.body.append(box);overlay={box,status,next:{hidden:true},bracket:{textContent:''}};
    current.memoryStatusTimer=window.setInterval(()=>sampleTournamentMemory(performance.now()),500);
    function armLaneWatchdog() {
        if(!current?.parallel || current.laneDone.every(Boolean)) return;
        window.clearTimeout(current.startTimeout);
        current.startTimeout=window.setTimeout(()=>{
            if(!current?.parallel)return;
            current.stopRequested=true;
            const completed=current.laneMatches.reduce((sum,count)=>sum+count,0);
            stats.lastSimulationError={format:'roundRobin',completedMatches:completed,
                expectedMatches:current.totalMatches,
                message:'Los carriles no reportaron avance durante 120 segundos; se detuvieron y se guardaron los combates terminados.'};
            if(stats.roundRobinLatest?.run) Object.assign(stats.roundRobinLatest.run,{
                completedMatches:completed,status:'interrupted',finishedAt:new Date().toISOString(),error:stats.lastSimulationError
            });
            persist();
            status.textContent='Sin avance durante 120 s; deteniendo y guardando los combates terminados…';
            for(const frame of current.frames) frame.contentWindow?.postMessage({type:'svmm-simulation-stop'},location.origin);
            current.stopFallback=window.setTimeout(()=>{
                if(!current?.parallel)return;
                for(let i=0;i<2;i++) if(!current.laneDone[i])
                    onLaneFinished(i,null,current.laneMatches[i]);
            },5000);
        },SIMULATION_STALL_TIMEOUT_MS);
    }

    function onLaneFinished(index,report,matchesDone,laneError=null) {
        if(!current?.parallel || current.laneDone[index])return;
        const lane=stats.roundRobinLatest?.run?.lanes?.[index];
        if(lane) Object.assign(lane,{completedMatches:matchesDone,status:laneError?'interrupted':report?'complete':'closed-without-report',
            ...(laneError?{error:laneError}:{})});
        if(laneError&&!stats.lastSimulationError) {
            stats.lastSimulationError={...laneError,failedLane:index+1,completedMatches:matchesDone,
                cause:'combat-runtime-error'};
            if(stats.roundRobinLatest?.run) Object.assign(stats.roundRobinLatest.run,{
                completedMatches:current.laneMatches.reduce((sum,count)=>sum+count,0)+matchesDone,
                status:'interrupted',finishedAt:new Date().toISOString(),error:stats.lastSimulationError
            });
            current.stopRequested=true;
            for(let laneIndex=0;laneIndex<2;laneIndex++) if(laneIndex!==index&&!current.laneDone[laneIndex])
                current.frames[laneIndex]?.contentWindow?.postMessage({type:'svmm-simulation-stop'},location.origin);
            persist();
        }
        if(!report && !stats.lastSimulationError) {
            stats.lastSimulationError={format:'roundRobin',failedLane:index+1,completedMatches:matchesDone,
                cause:'iframe-closed-without-report',
                message:'El carril '+(index+1)+' se cerró sin entregar su informe. El navegador pudo reiniciar el iframe por recursos, o el documento pudo fallar.'};
            if(stats.roundRobinLatest?.run) Object.assign(stats.roundRobinLatest.run,{
                completedMatches:current.laneMatches.reduce((sum,count)=>sum+count,0),status:'interrupted',
                finishedAt:new Date().toISOString(),error:stats.lastSimulationError
            });
            current.stopRequested=true;
            for(let lane=0;lane<2;lane++) if(lane!==index&&!current.laneDone[lane])
                current.frames[lane]?.contentWindow?.postMessage({type:'svmm-simulation-stop'},location.origin);
            persist();
        }
        current.laneDone[index]=true;current.laneReports[index]=report;current.laneMatches[index]=matchesDone;
        frames[index].title.textContent='Combate '+(index+1)+' · '+matchesDone+'/'+frames[index].pairs.length+
            (report?' · terminado':' · sin completar');
        if(!current.laneDone.every(Boolean))return;
        window.clearTimeout(current.startTimeout);window.clearTimeout(current.stopFallback);
        window.clearInterval(current.memoryStatusTimer);
        const combined=stats.roundRobin ?? {fighters:{},matchups:{},teams:{},recent:[],completedBatches:0,tools:{},mirrors:{}};
        const latest=stats.roundRobinLatest ??= emptyRoundRobinReport();
        for(const laneReport of current.laneReports)if(laneReport) {
            mergeObjectCounts(combined,laneReport);
            mergeObjectCounts(latest,laneReport);
        }
        const completedAll=current.laneMatches.reduce((sum,count)=>sum+count,0)===current.totalMatches;
        combined.completedBatches=current.previousBatches+(completedAll?1:0);
        latest.completedBatches=completedAll?1:0;
        stats.roundRobin=combined;
        current.matches=current.laneMatches.reduce((a,b)=>a+b,0);
        const measurement=finishMemoryProbe();
        stats.lastSimulationMemory={concurrency:2,matches:current.matches,measurement};
        if(latest.run) Object.assign(latest.run,{completedMatches:current.matches,
            skippedMatches:current.laneSkipped.reduce((sum,count)=>sum+count,0),
            status:completedAll?'complete':'interrupted',
            finishedAt:new Date().toISOString(),memory:measurement,
            ...(!completedAll&&stats.lastSimulationError?{error:stats.lastSimulationError}:{})});
        if(measurement?.averageMB!=null) {
            const aggregate=stats.simulationMemoryAggregate ??= {runs:0,samples:0,totalAverageMB:0,peakMB:0};
            aggregate.runs++;aggregate.samples+=measurement.samples;aggregate.totalAverageMB+=measurement.averageMB;
            aggregate.peakMB=Math.max(aggregate.peakMB,measurement.peakMB);
            aggregate.averageMB=Math.round(aggregate.totalAverageMB/aggregate.runs*100)/100;
        }
        persist();
        finish(current.stopRequested?'Simulación detenida':'Todos contra todos completo');
    }

    current.laneMessageHandler=event=>{
        if(event.origin!==location.origin||!current?.parallel)return;
        const data=event.data;
        if(data?.type==='svmm-simulation-lane-ready') {
            const entry=frames[data.laneId];
            if(!entry||event.source!==entry.frame.contentWindow||current.laneDone[data.laneId])return;
            entry.frame.contentWindow.postMessage({type:'svmm-simulation-start',laneId:data.laneId,
                roster:options.roster,lanePairs:entry.pairs,unlimitedTime:options.unlimitedTime,
                uniquePairs:options.uniquePairs},location.origin);
        } else if(data?.type==='svmm-simulation-progress') {
            const lane=data.laneId;if(!Number.isInteger(lane)||!frames[lane]||event.source!==frames[lane].frame.contentWindow)return;
            current.laneMatches[lane]=Math.max(current.laneMatches[lane],data.matches);
            if(data.skipped) {
                current.laneSkipped[lane]=(current.laneSkipped[lane]??0)+1;
                const laneRun=stats.roundRobinLatest?.run?.lanes?.[lane];
                if(stats.roundRobinLatest?.run) stats.roundRobinLatest.run.skippedMatches++;
                if(laneRun)laneRun.skippedMatches=(laneRun.skippedMatches??0)+1;
            }
            const laneRun=stats.roundRobinLatest?.run?.lanes?.[lane];
            if(laneRun) Object.assign(laneRun,{completedMatches:current.laneMatches[lane],status:'running'});
            armLaneWatchdog();
            frames[lane].title.textContent='Combate '+(lane+1)+' · '+data.matches+'/'+data.total;
            frames[lane].skip.disabled=false;
            status.textContent='Progreso: '+current.laneMatches.reduce((a,b)=>a+b,0)+'/'+current.totalMatches+
                (options.uniquePairs?' cruces únicos':' combates')+' · 2 simultáneos'+
                (current.laneSkipped.reduce((sum,count)=>sum+count,0)?' · '+current.laneSkipped.reduce((sum,count)=>sum+count,0)+' omitidos':'');
        } else if(data?.type==='svmm-simulation-combat-state') {
            const lane=data.laneId;
            if(!Number.isInteger(lane)||!frames[lane]||event.source!==frames[lane].frame.contentWindow)return;
            const laneRun=stats.roundRobinLatest?.run?.lanes?.[lane];
            if(laneRun) {
                laneRun.currentCombat=data.state==='in-progress'
                    ?{status:'en curso',blue:data.blue,red:data.red,match:data.match}
                    :data.state==='skipped'?{status:'omitido',blue:data.blue,red:data.red,match:data.match}
                    :{status:'terminado',blue:data.blue,red:data.red,match:data.match,winner:data.winner,reason:data.reason};
            }
            frames[lane].skip.disabled=data.state!=='in-progress';
            persist();
        } else if(data?.type==='svmm-simulation-lane-finished') {
            if(!Number.isInteger(data.laneId)||!frames[data.laneId]||event.source!==frames[data.laneId].frame.contentWindow)return;
            onLaneFinished(data.laneId,data.report,data.matches,data.error);
        }
    };
    window.addEventListener('message',current.laneMessageHandler);
    armLaneWatchdog();
}

export function tournamentStats(){
    const report = structuredClone(stats);
    for (const row of [...Object.values(report.winDamage ?? {}),...Object.values(report.roundRobin?.winDamage ?? {}),
        ...Object.values(report.roundRobinLatest?.winDamage ?? {})]) {
        row.winPercentByLeadingCategory = Object.fromEntries(Object.entries(row.winsLedBy).map(
            ([category, wins]) => [category, Math.round(1000 * wins / row.trackedWins) / 10]
        ));
    }
    return report;
}
function downloadStats() {
    const blob=new Blob([JSON.stringify(tournamentStats(),null,2),'\n'],{type:'application/json'});
    const url=URL.createObjectURL(blob);
    const link=document.createElement('a');link.href=url;link.download='resultados-torneo.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function downloadCharacterLab(fighter) {
    const report=stats.characterLabs?.[fighter];
    if(!report)return;
    const totalDamage=Object.values(report.damageByAttack??{}).reduce((sum,move)=>sum+move.damage,0);
    const payload={...report,
        latestRun:stats.characterLabLatest?.[fighter]??null,
        percentages:{
            guardTime:report.defense.decisionFrames?Math.round(10000*report.defense.guardFrames/report.defense.decisionFrames)/100:0,
            attackUses:Object.fromEntries(Object.entries(report.actions??{}).filter(([name])=>
                !['approach','guard','evade','roam'].includes(name)).map(([name,row])=>[name,row.percentOfAttacks??0])),
            damageByAttack:Object.fromEntries(Object.entries(report.damageByAttack??{}).map(([name,row])=>
                [name,{...row,damagePercent:totalDamage?Math.round(10000*row.damage/totalDamage)/100:0}]))
        },
        definitions:{attackUsePercent:'usos contados por el registro de decisiones de CPU / total de intentos de ataque',
            guardTimePercent:'frames de decisión en los que la CPU mantuvo guardia / frames de decisión totales',
            neverAttempted:'acciones que la estrategia de CPU tiene registradas en su catálogo explícito y no intentó; no incluye acciones manuales que la CPU todavía no sabe ejecutar'}
    };
    const blob=new Blob([JSON.stringify(payload,null,2),'\n'],{type:'application/json'});
    const url=URL.createObjectURL(blob);const link=document.createElement('a');
    link.href=url;link.download=`analisis-${fighter}.json`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function openCharacterLabMenu() {
    const d=makeDialog('Análisis individual de CPU');
    const pool=poolList();
    const fighter=addSelect(d,'Personaje a evaluar',pool.map(id=>[id,fighterLabel(id)]));
    const msg=document.createElement('p');
    msg.textContent='Juega una vez contra cada rival. El elegido va en el lado azul y usa CPU aislada. El JSON individual registra acciones intentadas, porcentajes, tiempo en guardia, bloqueos confirmados y daño por ataque.';
    d.append(msg,button('Iniciar análisis',()=>{
        const selected=fighter.value;d.close();
        startTournament({kind:'characterLab',roster:pool,characterLab:selected,teamSize:1,total:1,simulate:true,concurrency:1});
    }),button('Volver',()=>{d.close();openTournamentMenu();}));
    d.showModal();
}
function openSavedCharacterLabMenu() {
    const ids=Object.keys(stats.characterLabs??{});
    if(!ids.length) { showReport('Aún no hay análisis individuales guardados.'); return; }
    const d=makeDialog('Exportar análisis individual guardado');
    const choice=addSelect(d,'Personaje',ids.map(id=>[id,fighterLabel(id)]));
    d.append(button('Descargar JSON individual',()=>downloadCharacterLab(choice.value)),button('Cerrar',()=>d.close()));
    d.showModal();
}
function makeDialog(title) {
    const d=document.createElement('dialog');d.className='tournament-dialog';
    const h=document.createElement('h2');h.textContent=title;d.append(h);
    d.addEventListener('close',()=>d.remove());
    for(const name of ['keydown','keyup']) d.addEventListener(name,event=>event.stopPropagation());
    document.body.append(d);
    return d;
}
function button(text,click) {
    const b=document.createElement('button');b.type='button';b.textContent=text;b.onclick=click;return b;
}
function addSelect(box,label,choices) {
    const field=document.createElement('label');field.textContent=label;
    const select=document.createElement('select');
    select.replaceChildren(...choices.map(([key,title])=>new Option(title,key)));
    field.append(select);box.append(field);return select;
}
function fighterLabel(id) {
    return ({rock:'Mega Man',protoman:'Proto Man','megaman-zero':'MM Zero',zero:'Zero',
        x:'X',bass:'Bass',wily:'Wily',eggman:'Eggman',espio:'Espio',sonic:'Sonic',
        shadow:'Shadow',knuckles:'Knuckles',tails:'Tails',silver:'Silver',chaos:'Chaos',
        emerl:'Emerl','metal-sonic':'Metal Sonic'})[id] ?? id;
}
function mergeTeamRanking(history, fighters={}) {
    for (const [id,source] of Object.entries(fighters)) {
        const row=history[id] ??= {matches:0,wins:0,losses:0,draws:0};
        for (const key of ['matches','wins','losses','draws']) row[key]+=source[key]??0;
    }
    return history;
}

function teamRankingSection(title, fighters, open) {
    const section=document.createElement('details');
    section.open=open;
    const summary=document.createElement('summary');
    summary.textContent=title;
    const content=document.createElement('pre');
    const rows=Object.entries(fighters).sort((a,b)=>b[1].wins-a[1].wins ||
        (b[1].wins/(b[1].matches||1))-(a[1].wins/(a[1].matches||1)) ||
        fighterLabel(a[0]).localeCompare(fighterLabel(b[0]),'es'));
    let rank=0;
    let previous;
    content.textContent=rows.map(([id,row],index)=>{
        const rate=row.matches?row.wins/row.matches:0;
        if (row.wins!==previous?.wins || rate!==previous.rate) rank=index+1;
        previous={wins:row.wins,rate};
        return `${rank}. ${fighterLabel(id)} · ${row.wins} G / ${row.losses} P / ${row.draws} E · ${row.matches} PJ · ${(100*rate).toFixed(1)} %`;
    }).join('\n') || 'Sin combates terminados.';
    section.append(summary,content);
    return section;
}

function showReport(message, showLab = false, characterLab = null, showTeam = false) {
    const d=makeDialog(message||'Resultados de la CPU');
    const data=document.createElement('pre');
    const opponent=addSelect(d,'Cruces: consultar derrotas por rival',[]);
    const opponentDetails=document.createElement('pre');
    opponentDetails.className='tournament-matchup-details';
    d.append(opponentDetails);
    opponent.parentElement.hidden=true;
    opponentDetails.hidden=true;
    let activeOpponentReport=null;
    const renderOpponentDetails=()=>{
        if(!activeOpponentReport)return;
        const fighter=opponent.value;
        const matches=activeOpponentReport.matchups?.[fighter]??{};
        const rows=Object.entries(matches).sort((a,b)=>
            b[1].losses-a[1].losses||b[1].wins-a[1].wins||a[0].localeCompare(b[0]));
        opponentDetails.textContent=rows.length
            ?[`Derrotas de ${fighterLabel(fighter)} por rival`,`G / P / E = victorias / derrotas / empates`,'',
                ...rows.map(([rival,result])=>`${fighterLabel(rival).padEnd(14)} ${result.wins} G / ${result.losses} P / ${result.draws} E`+
                    (result.losses?` · ${fighterLabel(rival)} le ganó ${result.losses} ${result.losses===1?'vez':'veces'}`:''))].join('\n')
            :`Aún no hay cruces guardados para ${fighterLabel(fighter)} en este reporte.`;
    };
    const rank=(table)=>Object.entries(table).sort((a,b)=>{
        const ratio=s=>s.wins/Math.max(1,s.wins+s.losses+s.draws);
        return ratio(b[1])-ratio(a[1])||b[1].wins-a[1].wins;
    });
    const classification=table=>rank(table).map(([id,s])=>
        id.padEnd(13)+' '+s.wins+' G / '+s.losses+' P / '+s.draws+' E · '+(s.titles||0)+' títulos').join('\n')
        || 'Todavía no hay resultados en este formato.';
    const endingClassification=report=>{
        const rows=Object.entries(report?.winsByEnding??{}).sort((a,b)=>
            (b[1].ko+b[1].time)-(a[1].ko+a[1].time));
        return rows.length
            ?['Victorias por personaje','KO / tiempo / total','',
                ...rows.map(([id,result])=>`${fighterLabel(id).padEnd(14)} ${result.ko??0} KO / ${result.time??0} tiempo / ${(result.ko??0)+(result.time??0)} total`)].join('\n')
            :'Este reporte aún no tiene el desglose por personaje. Se contará en las partidas que terminen después de esta actualización.';
    };
    const match=addSelect(d,'Resultados',[
        ['','Clasificación 1v1'],['teams','Clasificación 3v3'],
        ...(stats.roundRobinLatest ? [['roundRobinLatest','Última simulación · todos contra todos']] : []),
        ...(stats.roundRobinLatest ? [['endingLatest','Victorias por KO/tiempo · última simulación']] : []),
        ...(stats.roundRobin ? [['roundRobin','Historial acumulado · todos contra todos']] : []),
        ...(stats.roundRobin ? [['endingRoundRobin','Victorias por KO/tiempo · historial acumulado']] : []),
        ...(stats.winsByEnding ? [['endingGeneral','Victorias por KO/tiempo · historial 1v1']] : []),
        ...Object.keys(stats.matchups).sort().map(id=>[id,'Cruces · '+id])
    ]);
    match.onchange=()=>{
        if(match.value==='endingLatest'||match.value==='endingRoundRobin'||match.value==='endingGeneral') {
            activeOpponentReport=null;
            opponent.parentElement.hidden=true;
            opponentDetails.hidden=true;
            const report=match.value==='endingLatest'?stats.roundRobinLatest:
                match.value==='endingRoundRobin'?stats.roundRobin:stats;
            data.textContent=endingClassification(report);
            return;
        }
        if (match.value==='roundRobin' || match.value==='roundRobinLatest') {
            const isLatest=match.value==='roundRobinLatest';
            const report=isLatest?stats.roundRobinLatest:stats.roundRobin;
            activeOpponentReport=report;
            const roster=report.run?.roster??Object.keys(report.fighters??{});
            const selectedOpponent=roster.includes(opponent.value)?opponent.value:roster[0];
            opponent.replaceChildren(...roster.map(id=>new Option(fighterLabel(id),id)));
            if(selectedOpponent)opponent.value=selectedOpponent;
            opponent.parentElement.hidden=roster.length===0;
            opponentDetails.hidden=roster.length===0;
            renderOpponentDetails();
            const {fighters,mirrors,completedBatches,endings}=report;
            const run=report.run;
            data.textContent=[
                ...(isLatest&&run?[
                    'Estado: '+({complete:'completo','in-progress':'en curso',interrupted:'interrumpido'}[run.status]??run.status),
                    'Roster: '+(run.roster??[]).join(', '),
                    'Repeticiones: '+(run.repetitions??1)+' · Espejos: '+(run.mirrors?'sí':'no'),
                    'Combates: '+(run.completedMatches??0)+'/'+(run.expectedMatches??0),''
                ]:[]),
                'Ejecuciones completas: '+completedBatches,
                'Por nocaut: '+(endings?.ko??0)+' · Por tiempo: '+(endings?.time??0),classification(fighters),'',
                'Espejos · azul / rojo / empate · por tiempo con menos de 15 PV de daño',
                '', 'Memoria de la última simulación', JSON.stringify(run?.memory ?? stats.lastSimulationMemory?.measurement ??
                    {available:false,reason:'Aún no hay una medición.'}),
                ...Object.entries(mirrors??{}).map(([id,s])=>id+' · '+s.blueWins+' / '+s.redWins+' / '+s.draws+' · '+s.lowDamage),
                ...(isLatest&&run?.error?['','Motivo de interrupción: '+run.error.message]:[])
            ].join('\n');
            return;
        }
        activeOpponentReport=null;
        opponent.parentElement.hidden=true;
        opponentDetails.hidden=true;
        if (!match.value || match.value==='teams') {
            data.textContent=classification(match.value==='teams'?stats.teams:stats.fighters);
            return;
        }
        const fighter = match.value;
        const row = stats.winDamage?.[fighter];
        const lines = Object.entries(stats.matchups[fighter]).map(([id,v])=>
            id.padEnd(13)+' '+v.wins+' G / '+v.losses+' P / '+v.draws+' E');
        if (row) {
            lines.push('', 'Victorias con daño registrado: '+row.trackedWins);
            for (const [category,wins] of Object.entries(row.winsLedBy).sort((a,b)=>b[1]-a[1])) {
                lines.push('Mayor daño de '+category+': '+wins+'/'+row.trackedWins+' ('+
                    (100*wins/row.trackedWins).toFixed(1)+' %)');
            }
        }
        data.textContent=lines.join('\n');
    };
    opponent.onchange=renderOpponentDetails;
    if (showLab && stats.roundRobinLatest) match.value='roundRobinLatest';
    else if (showLab && stats.roundRobin) match.value='roundRobin';
    match.onchange();
    if(characterLab) {
        const report=stats.characterLabs?.[characterLab];
        const run=stats.characterLabLatest?.[characterLab];
        const coverage=run?.defense?.decisionFrames?100*run.defense.guardFrames/run.defense.decisionFrames:0;
        const top=Object.entries(run?.actions??{}).filter(([key])=>!['approach','guard','evade','roam'].includes(key))
            .sort((a,b)=>b[1]-a[1]).slice(0,8);
        data.textContent=[`Análisis de CPU: ${fighterLabel(characterLab)}`,
            `Estado de esta ejecución: ${run?.status??'sin datos'} · combates: ${run?.completedMatches??run?.matches??0}/${run?.expectedMatches??'?'} · omitidos: ${run?.skippedMatches??0}`,
            ...(run?.activeCombat?[`Combate registrado: ${run.activeCombat.blue} vs. ${run.activeCombat.red} · ${run.activeCombat.status}`]:[]),
            ...(run?.error?[`Error: ${run.error.message}${run.error.stack?'\n'+run.error.stack:''}`]:[]),
            ...(run?.lastCheckpoint?[`Último registro: ${run.lastCheckpoint.blue.character} ${run.lastCheckpoint.blue.state} · ${run.lastCheckpoint.blue.health} PV; ${run.lastCheckpoint.red.character} ${run.lastCheckpoint.red.state} · ${run.lastCheckpoint.red.health} PV · ${run.lastCheckpoint.elapsedSeconds}s`]:[]),
            `Rivales enfrentados en esta ejecución: ${run?.matches??0}`,
            `Guardia: ${run?.defense?.guardFrames??0}/${run?.defense?.decisionFrames??0} frames · ${coverage.toFixed(2)} %`,
            `Bloqueos confirmados: ${run?.defense?.blocks??0}`,'',
            'Ataques más usados en esta ejecución · usos / % del total de ataques',
            ...top.map(([name,uses])=>`${MOVE_LABELS[name]??name}: ${uses} · ${run?.attackAttempts? (100*uses/run.attackAttempts).toFixed(2):'0.00'} %`),
            '',`Ataques de la estrategia CPU sin intento (acumulado): ${!report?.cpuStrategyMoveCatalog?.length?'este personaje aún no tiene catálogo de acciones de CPU definido':report.neverAttempted?.length?report.neverAttempted.map(name=>MOVE_LABELS[name]??name).join(', '):'ninguno según el catálogo registrado'}`,
            '',`Acumulado histórico: ${report?.matches??0} combates · ${report?.wins??0} G / ${report?.losses??0} P / ${report?.draws??0} E`].join('\n');
    }
    if (stats.teamLatest && !characterLab) {
        const wins=stats.teamLatest.intactWins;
        if (wins) {
            const notice=document.createElement('pre');
            notice.textContent=wins.length
                ? ['Victorias con los tres vivos · '+wins.length,...wins.map(win=>
                    'Combate '+win.match+' · '+win.roster.map(({id,finalHealth})=>
                        fighterLabel(id)+' ('+Math.round(finalHealth)+' PV)').join(' + ')
                    +' · '+(win.reason==='ko'?'KO':'tiempo'))].join('\n')
                : 'Ningún equipo ganador terminó con sus tres personajes vivos.';
            d.append(notice);
        }
        d.append(
            teamRankingSection('3v3 · Torneo actual',stats.teamLatest.fighters??{},showTeam),
            teamRankingSection('3v3 · Histórico por personaje',stats.teamHistory??{},showTeam)
        );
    }
    data.hidden=showTeam;
    d.append(data,
        ...(characterLab?[button(`Descargar análisis ${characterLab}.json`,()=>downloadCharacterLab(characterLab))]:[]),
        ...(stats.teamLatest?.bracket?[button('Ver cuadro de la copa',()=>showTrialBracket({history:stats.teamLatest.bracket}))]:[]),
        ...(stats.teamLatest?[button('Mejores equipos 3v3',openTeamPodiums),button('Descargar último torneo 3v3',downloadTeamReport)]:[]),
        button('Descargar resultados JSON',downloadStats),button('Cerrar',()=>d.close()));
    d.showModal();
}

function openRoundRobinMenu() {
    const d=makeDialog('Todos contra todos');
    const pool=poolList();
    const size=addSelect(d,'Luchadores',[['4','Elegir 4'],['8','Elegir 8'],['all','Todos ('+pool.length+')']]);
    const grid=document.createElement('div');grid.className='tournament-roster';d.append(grid);
    const checked=pool.map((id,i)=>{
        const field=document.createElement('label');
        const input=document.createElement('input');
        input.type='checkbox';input.checked=i<4;
        field.append(input,' '+id);grid.append(field);
        return {id,input,field};
    });
    size.onchange=()=>{for (const item of checked) item.field.hidden=size.value==='all';};
    const repeat=addSelect(d,'Repeticiones',[['1','1'],['2','2'],['4','4'],['8','8']]);
    const concurrency=addSelect(d,'Combates simultáneos',[['1','1 combate'],['2','2 combates (experimental)']]);
    concurrency.value='2';
    const mirrors=addSelect(d,'Combates espejo',[['yes','Incluir'],['no','Omitir']]);
    const msg=document.createElement('p');
    msg.textContent='Las repeticiones cuentan vueltas completas. Con 2 combates se usan dos instancias aisladas; la medición de memoria se guarda en el JSON.';
    d.append(msg,button('Simular cruces',()=>{
        const roster=size.value==='all'?pool:checked.filter(item=>item.input.checked).map(item=>item.id);
        if (size.value!=='all' && roster.length!==Number(size.value)) {
            msg.textContent='Selecciona exactamente '+size.value+' luchadores.';
            return;
        }
        const reportedRam=Number(navigator.deviceMemory);
        const heap=performance.memory;
        const lowHeadroom=heap&&Number.isFinite(heap.jsHeapSizeLimit)&&
            heap.jsHeapSizeLimit-heap.usedJSHeapSize<256*1024*1024;
        if(Number(concurrency.value)===2&&((Number.isFinite(reportedRam)&&reportedRam<=4)||lowHeadroom)) {
            concurrency.value='1';
            msg.textContent='Para cuidar la memoria, el navegador reporta poca capacidad disponible. Dejé 1 combate seleccionado; puedes iniciar así.';
            return;
        }
        d.close();
        startTournament({kind:'roundRobin',roster,mirrors:mirrors.value==='yes',
            total:Number(repeat.value),teamSize:1,simulate:true,concurrency:Number(concurrency.value)});
    }),button('Una vez por pareja · 2 pantallas',()=>{
        const roster=size.value==='all'?pool:checked.filter(item=>item.input.checked).map(item=>item.id);
        if(size.value!=='all' && roster.length!==Number(size.value)) {
            msg.textContent='Selecciona exactamente '+size.value+' luchadores.';
            return;
        }
        const reportedRam=Number(navigator.deviceMemory);
        const heap=performance.memory;
        const lowHeadroom=heap&&Number.isFinite(heap.jsHeapSizeLimit)&&heap.jsHeapSizeLimit-heap.usedJSHeapSize<256*1024*1024;
        if((Number.isFinite(reportedRam)&&reportedRam<=4)||lowHeadroom) {
            msg.textContent='Para cuidar la memoria, el navegador reporta poca capacidad disponible; usa “Simular cruces” con 1 combate.';
            return;
        }
        d.close();
        startTournament({kind:'roundRobin',roster,uniquePairs:true,unlimitedTime:true,total:1,
            teamSize:1,simulate:true,concurrency:2});
    }),button('Volver',()=>{d.close();openTournamentMenu();}));
    d.showModal();
}

function saveTeamPodium(history, report) {
    if (report?.status!=='complete' || history.some(entry=>entry.startedAt===report.startedAt)) return;
    const teams=topTeamLineups(report);
    if (teams.length) history.unshift({startedAt:report.startedAt,finishedAt:report.finishedAt,
        mode:report.mode,seed:report.seed,teams});
}

function openTeamPodiums() {
    const d=makeDialog('Mejores equipos 3v3');
    const criteria=document.createElement('p');
    criteria.textContent='Orden por victorias, victorias con los tres vivos y vida final media en victorias.';
    d.append(criteria);
    for (const [index,podium] of (stats.teamPodiums??[]).entries()) {
        const section=document.createElement('details');
        section.open=index===0;
        const summary=document.createElement('summary');
        summary.textContent=new Date(podium.finishedAt??podium.startedAt).toLocaleString('es-MX')
            +' · '+({balanced:'Sorteo equilibrado',manual:'Equipos creados',team:'Eliminación'}[podium.mode]??'3v3');
        const list=document.createElement('ol');
        list.className='team-podium';
        for (const team of podium.teams) {
            const item=document.createElement('li');
            const lineup=document.createElement('div');
            lineup.className='team-podium-lineup';
            for (const [position,id] of team.roster.entries()) {
                const card=document.createElement('div');
                const name=fighterLabel(id);
                if (combatPortraitFiles[id]) {
                    const portrait=document.createElement('img');
                    portrait.src='assets/hud/'+encodeURIComponent(combatPortraitFiles[id])+'.png';
                    portrait.alt='';
                    portrait.loading='lazy';
                    card.append(portrait);
                }
                const label=document.createElement('span');
                label.textContent=['Point','Mid','Anchor'][position]+' · '+name;
                card.append(label);
                lineup.append(card);
            }
            const results=document.createElement('p');
            results.textContent=team.wins+' G / '+team.losses+' P / '+team.draws+' E'
                +' · '+team.intactWins+' con los tres vivos'
                +(team.averageWinningHealth==null?'':' · '+Math.round(team.averageWinningHealth)+' PV totales de media al ganar');
            item.append(lineup,results);
            list.append(item);
        }
        section.append(summary,list);
        d.append(section);
    }
    if (!stats.teamPodiums?.length) {
        const empty=document.createElement('p');
        empty.textContent='Completa un torneo 3v3 para guardar su clasificación.';
        d.append(empty);
    }
    d.append(button('Cerrar',()=>d.close()));
    d.showModal();
}

function downloadTeamReport() {
    const report=stats.teamLatest;
    if (!report) return;
    const blob=new Blob([JSON.stringify(report,null,2),'\n'],{type:'application/json'});
    const url=URL.createObjectURL(blob);
    const link=document.createElement('a');
    link.href=url; link.download='torneo-3v3.json'; link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function openRescueMenu() {
    const d=makeDialog('Simular torneo con datos previos');
    const source=addSelect(d,'Clasificación',[['latest','Última simulación completa'],['history','Histórico 3v3']]);
    const pattern=addSelect(d,'Reparto de compañeros fuertes',[['mirrored','2–2–2 · mismo cruce por ambos lados'],['weighted','1–2–3 · seis alineaciones']]);
    const groups=document.createElement('div');
    const preview=document.createElement('div');
    const status=document.createElement('p');
    const roster=poolList();
    const choices=roster.map(id=>[id,fighterLabel(id)]);
    let placements=[];
    let fixtures=[];
    function readGroups() {
        return [placements.slice(0,3).map(field=>field.value),placements.slice(3).map(field=>field.value)];
    }
    function refreshRank() {
        const data=source.value==='history'?stats.teamHistory:stats.teamLastComplete?.fighters;
        const ranking=Object.entries(data??{}).filter(([id,row])=>roster.includes(id)&&row.matches>0)
            .sort((a,b)=>b[1].wins-a[1].wins ||
                b[1].wins/b[1].matches-a[1].wins/a[1].matches || a[0].localeCompare(b[0]));
        groups.replaceChildren();
        preview.replaceChildren();
        fixtures=[];
        placements=[];
        if (ranking.length<6) {
            status.textContent='Hace falta una clasificación con al menos seis personajes.';
            return;
        }
        const ranked=ranking.map(([id])=>id);
        const initial=[...ranked.slice(0,3),...ranked.slice(-3).reverse()];
        placements=initial.map((id,i)=>{
            const field=addSelect(groups,i<3?'Apoyo #'+(i+1):'Evaluado #'+(i-2),choices);
            field.value=id;
            field.onchange=()=>{preview.replaceChildren();fixtures=[];status.textContent='Vuelve a preparar los cruces.';};
            return field;
        });
        status.textContent='Puedes cambiar los seleccionados si hubo empate en el corte.';
    }
    function prepare() {
        preview.replaceChildren();
        fixtures=[];
        const [top,focus]=readGroups();
        if (top.length!==3 || focus.length!==3 || new Set([...top,...focus]).size!==6) {
            status.textContent='Elige tres apoyos y tres evaluados distintos.';
            return;
        }
        const candidates=roster.filter(id=>!top.includes(id)&&!focus.includes(id));
        const weighted=pattern.value==='weighted';
        const indices=weighted?[0,2,2,1,1,2]:[0,1,2];
        for (const [i,id] of focus.entries()) {
            for (const [j,index] of indices.entries()) {
                const support=top[index];
                const third=candidates[(i+j)%candidates.length];
                const rivals=roster.filter(other=>!focus.includes(other) && other!==support && other!==third);
                const rival=[0,1,2].map(n=>rivals[(i*3+j*3+n)%rivals.length]);
                const row=document.createElement('fieldset');
                const title=document.createElement('legend');
                title.textContent=fighterLabel(id)+' · cruce '+(j+1);
                row.append(title);
                const ally=addSelect(row,'Tercer compañero',candidates.map(other=>[other,fighterLabel(other)]));
                ally.value=third;
                const opponents=rival.map((other,k)=>{
                    const input=addSelect(row,'Rival '+(k+1),choices);
                    input.value=other;
                    return input;
                });
                const lineup=document.createElement('p');
                lineup.textContent='Point: '+fighterLabel(id)+' · Mid: '+fighterLabel(support);
                row.prepend(lineup);
                preview.append(row);
                fixtures.push({id,support,ally,opponents,side:j<3?0:1});
            }
        }
        status.textContent='Revisa los equipos. Se jugarán 18 combates.';
    }
    source.onchange=refreshRank;
    pattern.onchange=()=>{preview.replaceChildren();fixtures=[];status.textContent='Prepara los cruces para aplicar el reparto.';};
    d.append(groups,button('Preparar cruces',prepare),status,preview,button('Simular',()=>{
        if (!fixtures.length) {status.textContent='Prepara los cruces primero.';return;}
        const pairs=[];
        const [top,focus]=readGroups();
        for (const {id,support,ally,opponents,side} of fixtures) {
            const entries=[{roster:[id,support,ally.value]},{roster:opponents.map(input=>input.value)}];
            if (new Set(entries.flatMap(entry=>entry.roster)).size!==6) {
                status.textContent='Cada cruce debe tener seis personajes distintos.';
                return;
            }
            if (pattern.value==='mirrored') pairs.push(entries,[entries[1],entries[0]]);
            else pairs.push(side===0?entries:[entries[1],entries[0]]);
        }
        d.close();
        startTournament({kind:'teamSchedule',teamMode:'rescue',pairs,teamSize:3,total:1,simulate:true,
            rescue:{source:source.value,pattern:pattern.value,top,focus}});
    }),button('Volver',()=>{d.close();openTournamentMenu();}));
    refreshRank();
    d.showModal();
}

function openTeamScheduleMenu() {
    const d=makeDialog('Simulación 3v3');
    const mode=addSelect(d,'Equipos',[['balanced','Sorteo equilibrado (17 combates)'],['manual','Crear dos equipos']]);
    const seconds=addSelect(d,'Tiempo por combate',[['99','99 s'],['199','199 s'],['299','299 s']]);
    seconds.value=String(TEAM_SIM_SECONDS);
    const seed=document.createElement('input');
    seed.type='number'; seed.min='0'; seed.max='4294967295'; seed.value=String(Date.now()>>>0);
    const seedLabel=document.createElement('label');
    seedLabel.append('Semilla para repetir alineaciones ',seed);
    const picks=document.createElement('div');
    const roster=poolList();
    const fields=[];
    for (const side of ['Izquierda','Derecha']) {
        const team=[];
        for (const position of ['Point','Mid','Anchor']) {
            const select=addSelect(picks,side+' · '+position,roster.map(id=>[id,fighterLabel(id)]));
            select.selectedIndex=fields.length*3+team.length;
            team.push(select);
        }
        fields.push(team);
    }
    const status=document.createElement('p');
    mode.onchange=()=>{picks.hidden=mode.value!=='manual'; seedLabel.hidden=!picks.hidden;};
    mode.onchange();
    d.append(seedLabel,picks,status,button('Empezar',()=>{
        let pairs, seedValue=null;
        if (mode.value==='manual') {
            const teams=fields.map(team=>({roster:team.map(select=>select.value)}));
            if (teams.some(team=>new Set(team.roster).size!==3)) {
                status.textContent='Elige tres personajes distintos por equipo.';
                return;
            }
            pairs=[teams,[teams[1],teams[0]]];
        } else {
            seedValue=Number(seed.value);
            if (!seed.checkValidity() || seed.value==='' || !Number.isInteger(seedValue)) {
                status.textContent='Introduce una semilla entera válida.';
                return;
            }
            try { pairs=balancedTeamSchedule(roster,seedValue); }
            catch(error) { status.textContent=error.message; return; }
        }
        d.close();
        startTournament({kind:'teamSchedule',teamMode:mode.value,seed:seedValue,pairs,teamSeconds:Number(seconds.value),teamSize:3,total:1,simulate:true});
    }),button('Volver',()=>{d.close();openTournamentMenu();}));
    d.showModal();
}


function trialPhaseName(phase) {
    return {opening:'Apertura',recovery:'Repechaje',semifinal:'Semifinales',final:'Final'}[phase];
}

function trialRoster(entry, title) {
    const card=document.createElement('div');
    card.className='trial-team';
    const heading=document.createElement('strong');
    heading.textContent=title;
    card.append(heading);
    const lineup=document.createElement('div');
    lineup.className='team-podium-lineup';
    for (const id of entry.roster) {
        const member=document.createElement('div');
        const img=document.createElement('img');
        img.src='assets/hud/'+encodeURIComponent(combatPortraitFiles[id])+'.png';
        img.alt='';
        const label=document.createElement('span');
        label.textContent=fighterLabel(id);
        member.append(img,label);
        lineup.append(member);
    }
    card.append(lineup);
    return card;
}

function trialMatchNode(pair, title, winner) {
    const section=document.createElement('article');
    section.className='trial-match';
    const heading=document.createElement('h3');
    heading.textContent=title;
    const versus=document.createElement('div');
    versus.className='trial-versus';
    const badge=document.createElement('span');
    badge.textContent='VS';
    versus.append(trialRoster(pair[0],'Equipo '+pair[0].number+(winner===0?' · Gana':'')),badge,
        trialRoster(pair[1],'Equipo '+pair[1].number+(winner===1?' · Gana':'')));
    section.append(heading,versus);
    return section;
}

function showTrialBracket(trial) {
    const d=makeDialog('Cuadro de seis equipos');
    d.classList.add('trial-dialog');
    const run=current;
    if (run?.trial===trial) {
        run.paused=true;
        d.addEventListener('close',()=>{if(current===run)run.paused=false;});
    }
    const board=document.createElement('div');
    board.className='trial-board';
    for (const phase of ['opening','recovery','semifinal','final']) {
        const column=document.createElement('section');
        const heading=document.createElement('h3');
        heading.textContent=trialPhaseName(phase);
        column.append(heading);
        for (const [i,match] of trial.history.filter(match=>match.phase===phase).entries()) {
            column.append(trialMatchNode(match.pair,'Cruce '+(i+1)
                +(match.decidedBy==='draw-lot'?' · Pase por sorteo':''),match.winner));
        }
        if (run?.trial===trial && run.trial.phase===phase) {
            if (run.activePair) column.append(trialMatchNode(run.activePair,'En juego'));
            for (const pair of run.pairs) column.append(trialMatchNode(pair,'Pendiente'));
        }
        if (column.children.length===1) {
            const pending=document.createElement('p');
            pending.textContent='Por definir';
            column.append(pending);
        }
        board.append(column);
    }
    d.append(board);
    d.append(button('Cerrar',()=>d.close()));
    d.showModal();
}

function openTrialSix() {
    const d=makeDialog('Copa de seis equipos');
    d.classList.add('trial-dialog');
    const entries=TRIAL_TEAMS.map((roster,i)=>({roster:[...roster],number:i+1}));
    const pairs=[0,2,4].map(i=>[entries[i],entries[i+1]]);
    const rules=document.createElement('p');
    rules.textContent='Los tres ganadores avanzan. El repechaje da un cuarto pase y un sorteo decide las semifinales.';
    d.append(rules,...pairs.map((pair,i)=>trialMatchNode(pair,'Apertura · '+(i+1))),
        button('Simular copa',()=>{d.close();startTournament({kind:'trialSix',teamSize:3,total:1,pairs,simulate:true});}),
        button('Volver',()=>{d.close();openTournamentMenu();}));
    d.showModal();
}

function advanceTrialSix(pair,result) {
    const run=current, trial=run.trial;
    if (result==='draw' && !trial.replayed) {
        trial.replayed=true;
        launch(pair,true);
        return;
    }
    // En el segundo empate se sortea el pase para que el cuadro pueda avanzar.
    const winner=result==='draw'?Number(Math.random()<.5):result==='p1'?0:1;
    trial.replayed=false;
    const won=pair[winner], lost=pair[1-winner];
    trial.history.push({phase:trial.phase,pair,winner,decidedBy:result==='draw'?'draw-lot':'match'});
    if (trial.phase==='opening') {
        trial.winners.push(won);
        trial.losers.push(lost);
        if (!run.pairs.length) {
            trial.phase='recovery';
            trial.recovery=0;
            const [a,b,c]=shuffle(trial.losers);
            trial.waiting=c;
            run.pairs.push([a,b]);
        }
    } else if (trial.phase==='recovery') {
        if (trial.recovery===0) {
            trial.recoveryLeader=won;
            run.pairs.push([lost,trial.waiting]);
        } else if (trial.recovery===1) run.pairs.push([won,trial.recoveryLeader]);
        else {
            trial.phase='semifinal';
            const [a,b,c,d]=shuffle([...trial.winners,won]);
            trial.finalists=[];
            run.pairs.push([a,b],[c,d]);
        }
        trial.recovery++;
    } else if (trial.phase==='semifinal') {
        trial.finalists.push(won);
        if (trial.finalists.length===2) {
            trial.phase='final';
            run.pairs.push(trial.finalists);
        }
    } else {
        run.finished=1;
        run.teamReport.champion={number:won.number,roster:won.roster};
        finish('Campeón · '+keyOf(won));
        return;
    }
    launch(run.pairs.shift());
}

function setupRiftFight(run) {
    const ally=run.rift.allies[run.matches];
    const last=run.matches===run.rift.foes.length-1;
    if (last) {
        game.p2.paletteIndex=1;
        if (run.rift.id==='tails' || run.rift.id==='zero') {
            game.p2.maxHealth+=30;
            game.p2.health=game.p2.maxHealth;
        }
    }
    if (ally) {
        const reserve=createFighter(ally,game.p1.x,game.p1.feetY,game.p1.controls);
        game.riftGuest={reserve,slot:run.teamSize===3?1:0,buster:run.rift.id==='zero' && ally==='x'};
    }
}

function riftAssistLabel(run) {
    const guest=game.riftGuest;
    return guest ? 'Apoyo: '+fighterLabel(guest.reserve.characterId)+' · '+(guest.buster?'Buster · ':'')
        +(run.teamSize===3?'↓ + U / LT':'U / LB') : 'Apoyo de equipo';
}

function finishRiftFight(winner) {
    const run=current;
    const battle=endTournamentDamage(winner,game.resultReason,game.p2);
    for (const id of Object.keys(battle?.p1?.members??{})) run.riftParticipants.add(id);
    if (winner==='p1' && ++run.matches<run.pairs.length) {
        launch(run.pairs[run.matches]);
        return;
    }
    current=null;
    overlay?.box.remove();
    overlay=null;
    music.stop();
    game.riftGuest=null;
    game.controlOverrides=null;
    game.tournamentSeconds=null;
    game.gameState=GAME_STATE.MODE;
    const completed=winner==='p1';
    const d=makeDialog(completed?'Anomalía resuelta':'Ruta interrumpida');
    const info=document.createElement('p');
    if (completed) {
        const profile=run.profile;
        const before=riftLevel(profile.xp);
        profile.xp+=run.rift.xp;
        profile.wins++;
        profile.clears[run.rift.id]=(profile.clears[run.rift.id]??0)+1;
        for (const id of run.riftParticipants) if (run.rift.team.includes(id))
            profile.fighters[id]=(profile.fighters[id]??0)+run.rift.xp;
        try {
            saveRiftProfiles(run.profileData);
            info.textContent='+'+run.rift.xp+' XP de cuenta y de cada luchador de tu equipo que participó. Nivel '+before+' → '+riftLevel(profile.xp)+'.';
        } catch { info.textContent='Completaste la ruta. El navegador no pudo guardar la experiencia.'; }
    } else info.textContent='La ruta se reinicia desde su primer combate.';
    d.append(info);
    if (!completed) d.append(button('Reintentar desde el inicio',()=>{
        d.close();
        startRift(run.rift,run.profileData,run.profile);
    }));
    d.append(button('Volver al Atlas',()=>{d.close();openRiftMenu();}));
    d.showModal();
}

function startRift(rift,profileData,profile) {
    const pairs=rift.foes.map(roster=>[{roster:rift.team,human:true},{roster}]);
    startTournament({kind:'rift',rift,profileData,profile,pairs,teamSize:rift.team.length,total:1,simulate:false});
}

export function openRiftMenu() {
    const d=makeDialog('Atlas de Anomalías');
    d.classList.add('rift-dialog');
    const data=loadRiftProfiles();
    const active=data.active ? data.profiles[data.active] : null;
    const profile=active?.credential ? active : null;
    const text=document.createElement('p');
    text.textContent=profile?profile.name+' · Cuenta nivel '+riftLevel(profile.xp)+' · '+profile.xp+' XP'
        :'Entra con un perfil guardado en este navegador.';
    d.append(text);
    if (profile) {
        d.append(button('Cerrar sesión',()=>{
            try { saveRiftProfiles({...data,active:null}); }
            catch { text.textContent='No se pudo cerrar la sesión.'; return; }
            d.close();
            openRiftMenu();
        }));
    } else {
        const form=document.createElement('form');
        form.className='rift-account';
        const nameLabel=document.createElement('label');
        nameLabel.textContent='Usuario';
        const name=document.createElement('input');
        name.name='username';
        name.autocomplete='username';
        name.maxLength=24;
        name.required=true;
        if (active) name.value=active.name;
        nameLabel.append(name);
        const passwordLabel=document.createElement('label');
        passwordLabel.textContent='Contraseña';
        const password=document.createElement('input');
        password.type='password';
        password.name='password';
        password.autocomplete='current-password';
        password.minLength=8;
        password.maxLength=128;
        password.required=true;
        passwordLabel.append(password);
        const status=document.createElement('p');
        status.setAttribute('role','status');
        status.textContent=active
            ? 'Crea una contraseña con tu usuario anterior para conservar tu progreso.'
            : 'Perfil de este navegador. Usa una contraseña exclusiva para el juego.';
        const enter=button('Iniciar sesión',()=>{});
        const create=button('Crear cuenta',()=>{});
        enter.type=create.type='submit';
        form.append(nameLabel,passwordLabel,enter,create,status);
        form.onsubmit=async event=>{
            event.preventDefault();
            enter.disabled=create.disabled=true;
            try {
                await authenticateRiftProfile(loadRiftProfiles(),name.value,password.value,event.submitter===create);
                if (d.open) { d.close(); openRiftMenu(); }
            } catch(error) {
                status.textContent=error.message;
                enter.disabled=create.disabled=false;
            } finally {
                password.value='';
            }
        };
        d.append(form);
    }
    if (profile) {
        const levels=document.createElement('details');
        const summary=document.createElement('summary');
        summary.textContent='Niveles de personaje';
        const list=document.createElement('pre');
        list.textContent=poolList().map(id=>fighterLabel(id)+' · Nv. '+riftLevel(profile.fighters[id]??0)+' · '+(profile.fighters[id]??0)+' XP').join('\n');
        levels.append(summary,list);
        d.append(levels);
        const timer=document.createElement('p');
        const cards=document.createElement('div');
        cards.className='rift-cards';
        d.append(timer,cards);
        let displayed=null;
        const render=()=>{
            const windowId=riftWindow();
            const seconds=Math.ceil(((windowId+1)*RIFT_PERIOD-Date.now())/1000);
            timer.textContent='Próxima rotación en '+Math.floor(seconds/3600)+' h '+Math.floor(seconds%3600/60)+' min';
            if (displayed===windowId) return;
            displayed=windowId;
            cards.replaceChildren();
            for (const event of activeRifts(windowId)) {
                const card=document.createElement('article');
                const heading=document.createElement('h3');
                heading.textContent=event.title;
                const type=document.createElement('p');
                type.textContent=event.team.length+'v'+event.team.length+' · '+event.foes.length+' combates · '+event.xp+' XP';
                const story=document.createElement('p');
                story.textContent=event.story;
                const lineup=document.createElement('p');
                lineup.textContent='Equipo '+event.team.map(fighterLabel).join(' / ');
                card.append(type,heading,story,lineup,button('Iniciar ruta',()=>{
                    if (riftWindow()!==windowId) {render();return;}
                    d.close();
                    startRift(event,data,profile);
                }));
                cards.append(card);
            }
        };
        render();
        const interval=setInterval(render,1000);
        d.addEventListener('close',()=>clearInterval(interval),{once:true});
    }
    d.append(button('Volver',()=>{d.close();openTournamentMenu();}));
    d.showModal();
}

export function openTournamentMenu() {
    if(current)return;
    const d=makeDialog('Torneos');
    const kind=addSelect(d,'Formato',[['single','1v1'],['team','Equipos de tres'],['roster','Reparto completo · 1v1']]);
    const size=addSelect(d,'Participantes',[]);
    const mode=addSelect(d,'Modo',[['watch','Ver torneo CPU'],['play','Jugar contra CPU'],['simulate','Simular torneos']]);
    const picks=document.createElement('div');d.append(picks);
    const total=document.createElement('input');total.type='number';total.min='1';total.step='1';total.value='10';
    const amount=document.createElement('label');amount.textContent='Cantidad de torneos';amount.append(total);d.append(amount);
    const msg=document.createElement('p');
    function update() {
        const sizes=kind.value==='single'?[32,16,8,4]:kind.value==='team'?[8,4,2]:[poolList().length];
        const selected=size.value;
        size.replaceChildren(...sizes.map(n=>new Option(String(n),n)));
        if(sizes.includes(Number(selected)))size.value=selected;
        size.disabled=kind.value==='roster';
        amount.hidden=mode.value!=='simulate';
        picks.replaceChildren();
        if(mode.value==='play') for(let i=0;i<(kind.value==='team'?3:1);i++) {
            const choose=addSelect(picks,'Luchador '+(i+1),poolList().map(id=>[id,id]));
            choose.selectedIndex=i;
        }
        msg.textContent=mode.value==='simulate'?`Combates CPU de hasta ${kind.value==='team'?TEAM_SIM_SECONDS:SIM_SECONDS} s simulados. Puedes detener el lote en cualquier momento.`:'';
    }
    kind.onchange=mode.onchange=update;
    d.append(msg,button('Empezar',()=>{
        const n=mode.value==='simulate'?Number(total.value):1;
        const playerRoster=mode.value==='play'?[...picks.querySelectorAll('select')].map(s=>s.value):null;
        if(!Number.isSafeInteger(n)||n<1){msg.textContent='Introduce una cantidad entera de torneos.';return;}
        if(playerRoster && new Set(playerRoster).size!==playerRoster.length){msg.textContent='Elige tres luchadores distintos.';return;}
        const options={kind:kind.value,size:Number(size.value),teamSize:kind.value==='team'?3:1,
            total:n,playerRoster,simulate:mode.value==='simulate'};
        d.close();
        startTournament(options);
    }),button('Análisis por personaje',()=>{d.close();openCharacterLabMenu();}),
    button('Exportar análisis guardado',()=>{d.close();openSavedCharacterLabMenu();}),
    button('Simulación 3v3 equilibrada o manual',()=>{d.close();openTeamScheduleMenu();}),
    button('Todos contra todos',()=>{d.close();openRoundRobinMenu();}),
    button('Cuadro de seis equipos',()=>{d.close();openTrialSix();}),
    button('Atlas de Anomalías',()=>{d.close();openRiftMenu();}),
    button('Simular torneo con datos previos',()=>{d.close();openRescueMenu();}),
    button('Mejores equipos 3v3',()=>{d.close();openTeamPodiums();}),
    button('Datos de CPU',()=>{d.close();showReport();}),button('Volver',()=>d.close()));
    update();d.showModal();
}
