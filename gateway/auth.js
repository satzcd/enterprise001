import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { log } from './logger.js';
import { findUser } from './users.js';

const SECRET = process.env.JWT_SECRET;
const EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? '15m';
const ISSUER = 'toko-gateway';

// Hash palsu. Dipakai saat username tidak ditemukan, supaya waktu respons
// tidak membocorkan username mana yang terdaftar.
const DUMMY_HASH = bcrypt.hashSync('password-palsu', 10);

// POST /auth/login
export async function login(req, res) {
  if (!SECRET) {
    console.error('JWT_SECRET belum diisi.');
    return res.status(500).json({ message: 'Konfigurasi autentikasi gateway belum lengkap' });
  }

  const { username, password } = req.body ?? {};

  if (
    typeof username !== 'string' ||
    typeof password !== 'string' ||
    !username.trim() ||
    !password.trim()
  ) {
    return res.status(400).json({ message: 'Username dan password wajib diisi' });
  }

  const user = findUser(username.trim());
  const passwordOk = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);

  if (!user || !passwordOk) {
    log.warn('login gagal', { requestId: req.id, ip: req.ip });
    return res.status(401).json({ message: 'Username atau password salah' });
  }

  log.info('login berhasil', { requestId: req.id, userId: user.id, ip: req.ip });

  const token = jwt.sign(
    { role: user.role, name: user.name, username: user.username },
    SECRET,
    {
      algorithm: 'HS256',
      subject: String(user.id),
      issuer: ISSUER,
      expiresIn: EXPIRES_IN,
    },
  );

  res.json({
    message: 'Login berhasil',
    data: {
      token,
      user: {
        id: user.id,
        username: user.username,
        name: user.name,
        role: user.role,
      },
    },
  });
}

// Membaca token dari header Authorization. Hasilnya disimpan di req.user,
// atau req.authError kalau tokennya bermasalah. Middleware ini tidak menolak apa pun.
export function authenticate(req, res, next) {
  req.user = null;
  req.authError = null;

  const [scheme, token] = (req.get('authorization') ?? '').split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) return next();

  try {
    const payload = jwt.verify(token, SECRET, {
      algorithms: ['HS256'],
      issuer: ISSUER,
    });
    const id = Number(payload.sub);
    if (!Number.isInteger(id)) throw new Error('sub bukan angka');

    req.user = {
      id,
      username: payload.username,
      role: payload.role,
      name: payload.name,
    };
  } catch (error) {
    req.authError = error.name === 'TokenExpiredError' ? 'expired' : 'invalid';
  }

  next();
}

// Jawaban 401 untuk request yang butuh login tetapi belum punya token yang sah.
export function rejectUnauthenticated(req, res) {
  const messages = {
    expired: 'Sesi sudah berakhir, silakan login lagi',
    invalid: 'Token tidak valid',
  };

  res
    .set('WWW-Authenticate', 'Bearer')
    .status(401)
    .json({ message: messages[req.authError] ?? 'Silakan login terlebih dahulu' });
}