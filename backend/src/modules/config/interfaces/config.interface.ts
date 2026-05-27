export interface AppConfig {
  PORT: number;
  MONGO_URI: string;
  WEBTRANSPORT_ENABLED: boolean;
  WEBTRANSPORT_HOST: string;
  WEBTRANSPORT_PORT: number;
  WEBTRANSPORT_CERT_PATH: string;
  WEBTRANSPORT_KEY_PATH: string;
  NODE_ENV: 'local' | 'staging' | 'production';
}
