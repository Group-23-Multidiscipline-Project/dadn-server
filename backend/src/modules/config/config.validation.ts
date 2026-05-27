import Joi, { ObjectSchema } from 'joi';

export const configValidationSchema: ObjectSchema = Joi.object({
  PORT: Joi.number().default(3000),
  MONGO_URI: Joi.string().required(),
  WEBTRANSPORT_ENABLED: Joi.boolean().default(false),
  WEBTRANSPORT_HOST: Joi.string().default('0.0.0.0'),
  WEBTRANSPORT_PORT: Joi.number().port().default(4433),
  WEBTRANSPORT_CERT_PATH: Joi.string().default('./certs/localhost.crt'),
  WEBTRANSPORT_KEY_PATH: Joi.string().default('./certs/localhost.key'),
  NODE_ENV: Joi.string()
    .valid('local', 'staging', 'production')
    .default('local'),
});
