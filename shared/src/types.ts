/**
 * shared/types.ts — TypeScript types inferred from the zod schemas.
 *
 * Keep this file mechanical — every export is `z.infer<typeof X>`. Widening,
 * transforms, and enum aliasing all belong in schemas.ts.
 */

import type { z } from 'zod';
import type { CreateUserSchema, UserSchema, HealthSchema } from './schemas';
import type { IdParamSchema, PaginationQuerySchema, TrashQuerySchema } from './schemas/common';
import type {
  AuthUserSchema,
  UserRoleSchema,
  RegisterSchema,
  LoginSchema,
  EmailOnlySchema,
  ResetPasswordSchema,
  VerifyEmailSchema,
  SignInAccessSchema,
  SetSignInAccessSchema,
} from './schemas/auth';
import type { FileMetaSchema, FileListSchema } from './schemas/file';
import type {
  TaskSchema,
  TaskStatusSchema,
  CreateTaskSchema,
  UpdateTaskSchema,
  TaskListQuerySchema,
  TaskListSchema,
} from './schemas/task';

export type CreateUser = z.infer<typeof CreateUserSchema>;
export type User = z.infer<typeof UserSchema>;
export type Health = z.infer<typeof HealthSchema>;

/** Reusable common shapes — see shared/src/schemas/common.ts. */
export type IdParam = z.infer<typeof IdParamSchema>;
export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;
export type TrashQuery = z.infer<typeof TrashQuerySchema>;

/** Auth shapes — see shared/src/schemas/auth.ts. */
export type AuthUser = z.infer<typeof AuthUserSchema>;
export type UserRole = z.infer<typeof UserRoleSchema>;
export type Register = z.infer<typeof RegisterSchema>;
export type Login = z.infer<typeof LoginSchema>;
export type EmailOnly = z.infer<typeof EmailOnlySchema>;
export type SignInAccess = z.infer<typeof SignInAccessSchema>;
export type SetSignInAccess = z.infer<typeof SetSignInAccessSchema>;
export type ResetPassword = z.infer<typeof ResetPasswordSchema>;
export type VerifyEmail = z.infer<typeof VerifyEmailSchema>;

/** File-upload shapes — see shared/src/schemas/file.ts. */
export type FileMeta = z.infer<typeof FileMetaSchema>;
export type FileList = z.infer<typeof FileListSchema>;

/** Task — the reference resource. See shared/src/schemas/task.ts. */
export type Task = z.infer<typeof TaskSchema>;
export type TaskStatus = z.infer<typeof TaskStatusSchema>;
export type CreateTask = z.infer<typeof CreateTaskSchema>;
export type UpdateTask = z.infer<typeof UpdateTaskSchema>;
export type TaskListQuery = z.infer<typeof TaskListQuerySchema>;
export type TaskList = z.infer<typeof TaskListSchema>;
