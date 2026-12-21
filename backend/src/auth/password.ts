import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';

export const hashPassword = (plain: string): Promise<string> => bcrypt.hash(plain, env.BCRYPT_ROUNDS);
export const verifyPassword = (plain: string, hash: string): Promise<boolean> => bcrypt.compare(plain, hash);

/** A real hash of a random string, compared against for unknown emails to equalise timing. */
export const DUMMY_HASH = bcrypt.hashSync('timing-equaliser-not-a-real-password', 10);
