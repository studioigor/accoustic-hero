import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/cyrillic-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/cyrillic-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/cyrillic-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/inter/cyrillic-700.css';
import '@fontsource/rubik/latin-700.css';
import '@fontsource/rubik/cyrillic-700.css';
import '@fontsource/rubik/latin-800.css';
import '@fontsource/rubik/cyrillic-800.css';
import '@fontsource/rubik/latin-800-italic.css';
import '@fontsource/rubik/cyrillic-800-italic.css';
import './ui/theme/theme.css';
import { mountGame } from './ui/final/final-screen';

const dispose = mountGame(document.querySelector<HTMLElement>('.ah-screen')!);
if (import.meta.hot) import.meta.hot.dispose(dispose);
