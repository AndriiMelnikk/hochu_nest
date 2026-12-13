#!/usr/bin/env bash
# Скидання пароля співробітника адмінки Шукаю (або створення нового адміна, якщо логіна ще немає).
#   ssh -t agropan-vps /opt/shukayu/admin-reset-password.sh [login]
# Пароль вводиться приховано і передається в контейнер через stdin — не потрапляє в історію чи ps.
set -euo pipefail

LOGIN="$(printf '%s' "${1:-admin}" | tr '[:upper:]' '[:lower:]')"
[[ "$LOGIN" =~ ^[a-z0-9._@-]{3,64}$ ]] || { echo "bad login" >&2; exit 1; }

read -rsp "Новий пароль для \"$LOGIN\" (мін. 8 символів): " P1; echo
read -rsp "Ще раз: " P2; echo
[ "$P1" = "$P2" ] || { echo "Паролі не збігаються" >&2; exit 1; }
[ "${#P1}" -ge 8 ] || { echo "Пароль коротший за 8 символів" >&2; exit 1; }

printf '%s' "$P1" | docker exec -i -e ADMIN_RESET_LOGIN="$LOGIN" shukayu-api node -e '
const mongoose = require("mongoose");
const bcrypt = require("bcrypt");
let pw = "";
process.stdin.on("data", (c) => (pw += c));
process.stdin.on("end", async () => {
  try {
    const login = process.env.ADMIN_RESET_LOGIN;
    await mongoose.connect(process.env.MONGODB_URI);
    const col = mongoose.connection.db.collection("admin_users");
    const passwordHash = await bcrypt.hash(pw, 12);
    const now = new Date();
    const r = await col.updateOne(
      { login },
      {
        $set: { passwordHash, failedAttempts: 0, lockedUntil: null, isActive: true, updatedAt: now },
        $setOnInsert: { login, name: login, role: "admin", createdBy: "cli-reset", createdAt: now, lastLoginAt: null },
      },
      { upsert: true },
    );
    console.log(r.upsertedCount ? `Створено адміна "${login}"` : `Пароль для "${login}" оновлено, блокування знято`);
    process.exit(0);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
});'
