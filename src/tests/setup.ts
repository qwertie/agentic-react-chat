// Puts the HTML head's widgets in the @holders registries (`e`, `c`, `m`), which ARC's components
// render through.
import { initUi } from '@holders/core/react';
import { htmlHead } from '@holders/html';

initUi({ heads: htmlHead });
