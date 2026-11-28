export const ASSIST_CATEGORIES = Object.freeze({
    bass:'ofensiva', x:'ofensiva', shadow:'ofensiva', 'metal-sonic':'ofensiva', emerl:'ofensiva',
    rock:'presión', sonic:'presión', tails:'presión', chaos:'presión', espio:'presión',
    protoman:'defensa', 'megaman-zero':'defensa', silver:'defensa',
    wily:'intercepción', zero:'intercepción', knuckles:'intercepción', eggman:'intercepción'
});

export const TEAM_POSITIONS = ['point','mid','anchor'];

export function balancedTeamSchedule(roster, seed) {
    if (roster.length !== 17 || new Set(roster).size !== 17) {
        throw new Error('El sorteo equilibrado requiere 17 personajes distintos.');
    }
    const order = [...roster];
    let state = seed >>> 0;
    for (let i=order.length-1; i>0; i--) {
        state = (Math.imul(state,1664525)+1013904223) >>> 0;
        const j = state % (i+1);
        [order[i],order[j]] = [order[j],order[i]];
    }
    return order.map((_,index)=>[[0,1,3],[4,8,13]].map(offsets=>({
        roster:offsets.map(offset=>order[(index+offset)%order.length])
    })));
}

const score = () => ({matches:0,wins:0,losses:0,draws:0,winRate:0});
function tally(row,result) {
    row.matches++;
    row[result]++;
    row.winRate = row.wins/row.matches;
}

export function recordTeamMatch(report, pair, winner, reason, elapsed, damage) {
    const teams = {};
    for (const [index, side] of ['p1','p2'].entries()) {
        const roster = pair[index].roster;
        const result = winner==='draw' ? 'draws' : winner===side ? 'wins' : 'losses';
        const details = roster.map((id,position)=>({
            id,position:TEAM_POSITIONS[position],assistCategory:ASSIST_CATEGORIES[id],
            ...damage?.[side]?.members?.[id]
        }));
        const lineup = report.lineups[roster.join('+')] ??= {
            ...score(), leader:roster[0], assistants:details.slice(1).map(row=>row.assistCategory)
        };
        tally(lineup,result);
        teams[side] = details;
        for (const member of details) {
            const row = report.fighters[member.id] ??= {
                ...score(), assistCategory:member.assistCategory, sides:{},positions:{},partners:{},
                activeMs:0, activeDamage:0, assistDamage:0, activeDamageTaken:0, assistDamageTaken:0,
                assistCalls:0, assistHits:0, assistBlocks:0, knockouts:0, lastStanding:0, comebacks:0
            };
            tally(row,result);
            tally(row.sides[side] ??= score(),result);
            tally(row.positions[member.position] ??= score(),result);
            for (const key of ['activeMs','activeDamage','assistDamage','activeDamageTaken','assistDamageTaken','assistCalls','assistHits','assistBlocks','knockouts']) {
                row[key] += member[key] ?? 0;
            }
            if (member.lastStanding) {
                row.lastStanding++;
                if (result==='wins' && member.lastStanding.enemies>1) row.comebacks++;
            }
            for (const partner of roster.filter(id=>id!==member.id)) {
                const duo = row.partners[partner] ??= {...score(), withThird:{}};
                tally(duo,result);
                const third = roster.find(id=>id!==member.id && id!==partner);
                tally(duo.withThird[third] ??= score(),result);
            }
        }
    }
    report.matches.push({winner,reason,elapsed,teams});
}
