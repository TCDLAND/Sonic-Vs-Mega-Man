export const TRIAL_TEAMS = [
    ['x','metal-sonic','shadow'], ['bass','knuckles','eggman'], ['wily','tails','espio'],
    ['sonic','zero','protoman'], ['megaman-zero','chaos','silver'], ['rock','emerl','protoman']
];

export const RIFT_EVENTS = [
    {id:'tails', title:'Turbinas fuera de control', story:'Una señal tomó el taller de Tails. Corta la transmisión antes de que alcance la ciudad.', team:['sonic'], foes:[['metal-sonic'],['tails']], allies:['silver','knuckles'], stage:'eggman-entry', xp:160},
    {id:'zero', title:'Código carmesí', story:'Zero interceptó un programa corrupto. X ha preparado un disparo de apoyo para detenerlo.', team:['rock'], foes:[['bass'],['zero']], allies:['protoman','x'], stage:'highway', xp:180},
    {id:'egg', title:'Apagón en órbita', story:'Eggman perdió el mando de la estación. Recupera sus tres núcleos antes de que caiga sobre la ciudad.', team:['eggman','tails','knuckles'], foes:[['metal-sonic','espio','chaos'],['wily','bass','zero'],['metal-sonic','x','emerl']], allies:['silver','sonic','protoman'], stage:'death-egg', xp:300},
    {id:'chaos', title:'La marea de cristal', story:'Dos corrientes de energía mantienen abierto el altar. Silver debe romper ambas.', team:['silver'], foes:[['espio'],['chaos']], allies:['tails','x'], stage:'altar', xp:150},
    {id:'emerl', title:'Eco de combate', story:'Emerl está copiando datos falsos del museo. Recupera el registro original.', team:['megaman-zero','protoman','rock'], foes:[['emerl','bass','wily'],['x','emerl','metal-sonic']], allies:['knuckles','silver'], stage:'museum', xp:220},
    {id:'shadow', title:'Minuto perdido', story:'Shadow repite el mismo minuto. Un combate en el momento correcto puede romper el ciclo.', team:['knuckles'], foes:[['shadow']], allies:['sonic'], stage:'emerald-zone', xp:100},
    {id:'bass', title:'Orden cancelada', story:'Treble detectó una orden falsa. Bass tiene que llegar al transmisor antes de que vuelva a activarse.', team:['bass'], foes:[['protoman'],['rock'],['wily']], allies:['emerl','shadow','eggman'], stage:'wily', xp:240},
    {id:'signal', title:'Señal de auxilio', story:'Tres máquinas abandonaron una misión de rescate y ahora custodian a los rehenes.', team:['espio','metal-sonic','shadow'], foes:[['tails','knuckles','sonic']], allies:['chaos'], stage:'highway', xp:120}
];

export const RIFT_PERIOD=6*60*60*1000;
export const riftWindow=(time=Date.now())=>Math.floor(time/RIFT_PERIOD);
export function activeRifts(windowId=riftWindow()) {
    return [0,1,2].map(offset=>RIFT_EVENTS[(windowId*3+offset)%RIFT_EVENTS.length]);
}

const key='svmm-rift-profiles-v1';
export function loadRiftProfiles() {
    try {
        const data=JSON.parse(localStorage.getItem(key));
        if (data?.profiles && typeof data.profiles==='object') return data;
    } catch {}
    return {active:null,profiles:{}};
}
export function saveRiftProfiles(data) { localStorage.setItem(key,JSON.stringify(data)); }
export const riftLevel=xp=>1+Math.floor(Math.sqrt(xp/100));
export const newRiftProfile=name=>({name,xp:0,fighters:{},clears:{},wins:0});
