import { registerAs } from '@nestjs/config';

export default registerAs('novaPoshta', () => ({
  apiUrl: process.env.NOVA_POSHTA_API_URL || 'https://api.novaposhta.ua/v2.0/json/',
  // Без ключа пошук міст повертає 503 NOVA_POSHTA_NOT_CONFIGURED
  apiKey: process.env.NOVA_POSHTA_API_KEY || '',
}));
