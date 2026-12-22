// Puts the HTML head's widgets in the Hydra registries (`e`, `c`, `m`), which ARC's components
// render through.
import { initUi } from '@loyc/hydra/react';
import { htmlHead } from '@loyc/hydra-html';

initUi({ heads: htmlHead });
