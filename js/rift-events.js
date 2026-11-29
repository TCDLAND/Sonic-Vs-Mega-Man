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

async function passwordVerifier(password,salt) {
    if (!globalThis.crypto?.subtle) throw new Error('Abre el juego con HTTPS o desde localhost para usar perfiles.');
    const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveBits']);
    const bits=await crypto.subtle.deriveBits({
        name:'PBKDF2',salt:new Uint8Array(salt),iterations:600000,hash:'SHA-256'
    },key,256);
    return Array.from(new Uint8Array(bits),byte=>byte.toString(16).padStart(2,'0')).join('');
}

export async function authenticateRiftProfile(data,name,password,create=false) {
    const user=name.trim().normalize('NFKC');
    if (user.length<3 || user.length>24 || !/^[\p{L}\p{N}_-]+$/u.test(user))
        throw new Error('Usa de 3 a 24 caracteres: letras, números, guion o guion bajo.');
    if (password.length<8 || password.length>128)
        throw new Error('La contraseña debe tener entre 8 y 128 caracteres.');
    const id='pilot:'+user.toLowerCase();
    const previous=data.profiles[id];
    if (create && previous?.credential) throw new Error('Ese usuario ya existe en este navegador.');
    if (!create && !previous?.credential) throw new Error('Usuario o contraseña incorrectos.');
    let profile=previous;
    if (create) {
        const salt=Array.from(crypto.getRandomValues(new Uint8Array(16)));
        profile={...(previous??newRiftProfile(user)),credential:{salt,hash:await passwordVerifier(password,salt)}};
    } else {
        const {salt,hash}=profile.credential;
        if (await passwordVerifier(password,salt)!==hash) throw new Error('Usuario o contraseña incorrectos.');
    }
    const next={...data,active:id,profiles:{...data.profiles,[id]:profile}};
    saveRiftProfiles(next);
    return next;
}
