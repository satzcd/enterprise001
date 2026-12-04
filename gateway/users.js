// Daftar user untuk belajar. Password semua akun: rahasia123
// Yang disimpan adalah hash bcrypt, bukan password aslinya.
export const users = [
  {
    id: 1,
    username: 'budi',
    name: 'Budi Santoso',
    role: 'customer',
    passwordHash: '$2b$10$fQgwslabiCx3ZhXBnYSLZe1Q5EFP/L7oGDm8MCzi40KfgdTBVMOgO',
  },
  {
    id: 2,
    username: 'siti',
    name: 'Siti Rahma',
    role: 'customer',
    passwordHash: '$2b$10$gbeI4KqyM8eK0gYc1wKfr.5LuZDpTeJkiXkDBjVPxpn5zm5heNivm',
  },
  {
    id: 3,
    username: 'admin',
    name: 'Admin Toko',
    role: 'admin',
    passwordHash: '$2b$10$3THuQDFnBBtzIcia9tfZ4OZ18HP.1HWms/oyXNN.QnBKwCM42HksC',
  },
];

export function findUser(username) {
  return users.find((user) => user.username === username);
}