import { toast } from '../state/store';

/** Copy a code block's text, with the toast every Copy code button shows (chat replies and the Markdown preview). */
export const copyCode = (code: string) => void navigator.clipboard?.writeText(code).then(() => toast('Copied code', { icon: 'copy' }), () => {});
