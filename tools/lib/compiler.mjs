// GCC and Clang emit the suggested replacement in a note or a trailing "did you mean".
export function compilerDiagnostics(output) {
  return [...output.matchAll(/^(.+?):(\d+):(?:(\d+):)? (fatal error|error|warning|note): (.+)$/gm)]
    .slice(0, 24).map(([,file,line,column,severity,message]) => {
      const replacement = /did you mean ['‘`"]([^'’`"]+)['’`"]/.exec(message)?.[1];
      const suggestion = replacement ? 'Check the spelling against ' + replacement
        : /No such file or directory|file not found/.test(message) ? 'Check the include path and fetched dependencies'
        : /implicit declaration/.test(message) ? 'Look up the declaration with cw docs and include its header'
        : undefined;
      return { file, line: +line, column: column ? +column : undefined, severity, message, suggestion };
    });
}
