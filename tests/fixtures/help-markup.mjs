// [SPEC-UI-1] The markup of a label that carries help: `<span class="help" …>Label<span class="help-tip" …>Text</span></span>`.
// `foldHelp` leaves the label alone, for the tests that read the layout of a line; `helpsOf` lists what each label says.
const HELP =
  /<span class="help[^"]*" data-help="true" tabindex="0" aria-describedby="([^"]*)">(.*?)<span id="\1" class="help-tip" role="tooltip" popover="manual">(.*?)<\/span><\/span>/g;

export const foldHelp = (markup) => markup.replace(HELP, '$2');

export const helpsOf = (markup) => [...markup.matchAll(HELP)].map((match) => ({ label: match[2], text: match[3] }));
