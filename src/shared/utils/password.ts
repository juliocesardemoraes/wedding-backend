export const hashPassword = (plain: string) =>
  Bun.password.hash(plain, { algorithm: "bcrypt", cost: 10 });

export async function verifyPassword(
  plain: string,
  hash: string,
): Promise<boolean> {
  try {
    return await Bun.password.verify(plain, hash);
  } catch {
    return false;
  }
}

const DUMMY_HASH = await hashPassword("timing-equaliser");
export const burnPasswordCheck = (plain: string) =>
  verifyPassword(plain, DUMMY_HASH);
