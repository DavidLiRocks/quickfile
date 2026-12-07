import type { SupportedLocale } from '../../contracts/v03';
import ar from './ar.json';
import de from './de.json';
import en from './en.json';
import es from './es.json';
import fr from './fr.json';
import hi from './hi.json';
import id from './id.json';
import it from './it.json';
import ja from './ja.json';
import ko from './ko.json';
import ptBR from './pt-BR.json';
import ru from './ru.json';
import zhHans from './zh-Hans.json';
import zhHant from './zh-Hant.json';

export const updateCatalogs = {
  ar, de, en, es, fr, hi, id, it, ja, ko, 'pt-BR': ptBR, ru, 'zh-Hans': zhHans, 'zh-Hant': zhHant,
} satisfies Record<SupportedLocale, Record<keyof typeof en, string>>;
