/**
 * Разова міграція: прибирає `googleId: null` з акаунтів, створених із паролем.
 * Унікальний sparse-індекс враховує null, тому другий такий акаунт ловив дублікат ключа.
 * Запуск: MONGODB_URI=... npm run migrate:unset-null-google-id [-- --dry-run]
 */
import mongoose from 'mongoose';

async function run() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');
  const dryRun = process.argv.includes('--dry-run');

  await mongoose.connect(uri);
  const accounts = mongoose.connection.collection('accounts');
  const filter = { googleId: { $type: 'null' } };

  const affected = await accounts.countDocuments(filter);
  console.log(`Accounts with googleId: null — ${affected}`);
  if (!dryRun && affected > 0) {
    const { modifiedCount } = await accounts.updateMany(filter, { $unset: { googleId: '' } });
    console.log(`Updated: ${modifiedCount}`);
  }
  await mongoose.disconnect();
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
