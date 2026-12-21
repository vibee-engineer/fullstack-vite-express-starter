/**
 * Mongoose parallel of the Prisma `AuthIdentity` model: an outside sign-in
 * identity (today only 'google', whose `subject` is the broker's per-app `sub`)
 * linked to one User. `(provider, subject)` is unique, so a concurrent first
 * sign-in can create the link only once. Imported dynamically by
 * `authRepository.ts`.
 */
import mongoose, { type Model, type Types } from 'mongoose';

const { Schema, model, models } = mongoose;

export interface AuthIdentityDoc {
  provider: string;
  subject: string;
  userId: Types.ObjectId;
  createdAt: Date;
}

const AuthIdentitySchema = new Schema<AuthIdentityDoc>(
  {
    provider: { type: String, required: true },
    subject: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
AuthIdentitySchema.index({ provider: 1, subject: 1 }, { unique: true });

export const AuthIdentity: Model<AuthIdentityDoc> =
  (models.AuthIdentity as Model<AuthIdentityDoc> | undefined) ??
  model<AuthIdentityDoc>('AuthIdentity', AuthIdentitySchema);
