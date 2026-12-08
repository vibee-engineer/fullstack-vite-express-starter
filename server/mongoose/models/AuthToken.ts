/**
 * Mongoose parallel of the Prisma `AuthToken` model: single-use emailed tokens
 * (password reset, email verification). Only the sha256 of the token is stored.
 * `expiresAt` carries a TTL index, so Mongo sweeps expired rows; the repository
 * also treats an expired row as absent, so a lapse in the sweep never accepts a
 * stale token. Imported dynamically by `authRepository.ts`.
 */
import mongoose, { type Model, type Types } from 'mongoose';

const { Schema, model, models } = mongoose;

export interface AuthTokenDoc {
  tokenHash: string;
  userId: Types.ObjectId;
  purpose: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

const AuthTokenSchema = new Schema<AuthTokenDoc>(
  {
    tokenHash: { type: String, required: true, unique: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    purpose: { type: String, required: true },
    // TTL index: Mongo deletes the row ~60s after expiresAt.
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
    usedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
AuthTokenSchema.index({ userId: 1, purpose: 1, createdAt: -1 });

export const AuthToken: Model<AuthTokenDoc> =
  (models.AuthToken as Model<AuthTokenDoc> | undefined) ??
  model<AuthTokenDoc>('AuthToken', AuthTokenSchema);
