// No authored waves. Only the FFT, sampled at the same time as the boat.
process.argv.push('--app','water_open_sea','--ocean');
if (!process.argv.includes('--hosts')) process.argv.push('--hosts','native,romdev,chromium,wcnative');
await import('./water-surface.mjs');
