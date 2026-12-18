import { ApiBody } from '@nestjs/swagger';
import { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { ZodType, toJSONSchema } from 'zod';

/** Single source of truth: the zod schema that validates the body also documents it. */
export const ApiZodBody = (schema: ZodType) => ApiBody({ schema: toJSONSchema(schema, { io: 'input' }) as SchemaObject });
