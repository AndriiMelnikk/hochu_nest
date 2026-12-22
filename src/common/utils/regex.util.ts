/** Екранує спецсимволи, щоб текст користувача шукався буквально, а не як регулярний вираз. */
export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
