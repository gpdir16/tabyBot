let windowOpen = null;

export function setBrowserWindowOpen(open) {
    windowOpen = open === null || open === undefined ? null : Boolean(open);
}

export function browserWindowOpen() {
    return windowOpen;
}
