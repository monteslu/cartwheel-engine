import { captureApp } from './render-capture.mjs';
export { gpu, host } from './render-capture.mjs';
export const capture = (...args) => captureApp('gi_room', ...args);
