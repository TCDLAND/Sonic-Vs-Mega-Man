const cache=new Map();

export function loadGameImage(url) {
    let image=cache.get(url);
    if (!image) {
        image=new Image();
        image.decoding='async';
        image.src=url;
        cache.set(url,image);
    }
    return image;
}

export function lazyGameImages(paths) {
    return Object.defineProperties({},Object.fromEntries(
        Object.entries(paths).map(([key,url])=>[key,{enumerable:true,get:()=>loadGameImage(url)}])
    ));
}
