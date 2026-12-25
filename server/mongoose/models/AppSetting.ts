/**
 * Mongoose parallel of the Prisma `AppSetting` model: one small string setting
 * the app itself owns (today only `signInAccess`, who may sign in: see
 * services/auth/access.ts). `key` is unique, so a concurrent first write
 * upserts one row. Imported dynamically by `authRepository.ts`.
 */
import mongoose, { type Model } from 'mongoose';

const { Schema, model, models } = mongoose;

export interface AppSettingDoc {
  key: string;
  value: string;
  updatedAt: Date;
}

const AppSettingSchema = new Schema<AppSettingDoc>(
  {
    key: { type: String, required: true, unique: true },
    value: { type: String, required: true },
  },
  { timestamps: { createdAt: false, updatedAt: true } },
);

export const AppSetting: Model<AppSettingDoc> =
  (models.AppSetting as Model<AppSettingDoc> | undefined) ??
  model<AppSettingDoc>('AppSetting', AppSettingSchema);
