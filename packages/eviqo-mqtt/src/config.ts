/**
 * Configuration management for Eviqo MQTT Gateway
 */

export interface MqttConfig {
  url: string;
  clientId: string;
  keepalive: number;
  reconnectPeriod: number;
}

export interface EviqoConfig {
  email: string;
  password: string;
}

export interface GatewayConfig {
  mqtt: MqttConfig;
  eviqo: EviqoConfig;
  topicPrefix: string;
  discoveryPrefix: string;
  pollInterval: number;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  /** Interval in ms to force websocket reconnection (default: 24 hours). Set to 0 to disable. */
  wsReconnectInterval: number;
  /**
   * The Eviqo cloud streams live updates for only ONE charger at a time (the
   * most recently selected). With two or more chargers the gateway re-selects
   * them in turn every this many ms so each gets fresh readings. 0 disables.
   */
  deviceRotateInterval: number;
  /**
   * Rotation interval in ms while no charger is charging (nothing changes
   * quickly then), to cut traffic to the Eviqo cloud. Noticing a new session
   * can take up to this times the number of chargers.
   */
  deviceRotateIdleInterval: number;
  /**
   * Minimum ms between published changes of the same sensor topic (see
   * PublishThrottle). Repeats of an unchanged value are always dropped. 0
   * publishes every update.
   */
  publishMinInterval: number;
  /**
   * On each rotation tick also request the selected device's page and publish
   * its current values, so changes missed while another device was selected
   * (e.g. the end of a charging session) are corrected within one rotation.
   */
  rotateRefreshPage: boolean;
}

/**
 * Build MQTT URL from environment, replacing auto_* placeholders with
 * discovered values from EVIQO_MQTT_HOST, EVIQO_MQTT_USER, EVIQO_MQTT_PASS
 */
function buildMqttUrl(): string {
  const mqttUrl = process.env.EVIQO_MQTT_URL;
  if (!mqttUrl) {
    throw new Error('EVIQO_MQTT_URL environment variable is required');
  }

  // Parse the URL to handle auto_* placeholders
  const url = new URL(mqttUrl);

  // Replace auto_hostname with discovered host
  if (url.hostname === 'auto_hostname') {
    const host = process.env.EVIQO_MQTT_HOST;
    if (!host) {
      throw new Error('MQTT auto-discovery failed: EVIQO_MQTT_HOST not set');
    }
    url.hostname = host;
  }

  // Add port from auto-discovery if not specified and available
  if (!url.port && process.env.EVIQO_MQTT_PORT) {
    url.port = process.env.EVIQO_MQTT_PORT;
  }

  // Replace auto_username with discovered username
  if (url.username === 'auto_username') {
    const user = process.env.EVIQO_MQTT_USER;
    if (user) {
      url.username = user;
    } else {
      // No username available, remove credentials
      url.username = '';
      url.password = '';
    }
  }

  // Replace auto_password with discovered password
  if (url.password === 'auto_password' && url.username) {
    const pass = process.env.EVIQO_MQTT_PASS;
    if (pass) {
      url.password = pass;
    } else {
      url.password = '';
    }
  }

  return url.toString();
}

/**
 * Read an integer setting from the environment.
 *
 * Unset or unparsable values fall back to the default, and values below `min`
 * are raised to it, so a typo cannot turn a timer into a busy loop (Node runs
 * a NaN or 0 ms interval every 1 ms). With `allowZero`, 0 means "disabled".
 */
function intEnv(name: string, def: number, min: number, allowZero = false): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return def;
  const value = Number(raw.trim());
  if (!Number.isInteger(value)) {
    console.warn(`${name}=${JSON.stringify(raw)} is not an integer, using ${def}`);
    return def;
  }
  if (allowZero && value === 0) return 0;
  if (value < min) {
    console.warn(`${name}=${value} is below the minimum ${min}, using ${min}`);
    return min;
  }
  return value;
}

/**
 * Load configuration from environment variables
 */
export function loadConfig(): GatewayConfig {
  const config: GatewayConfig = {
    mqtt: {
      url: buildMqttUrl(),
      clientId: process.env.MQTT_CLIENT_ID || `eviqo-mqtt-${Date.now()}`,
      keepalive: intEnv('MQTT_KEEPALIVE', 60, 10),
      reconnectPeriod: intEnv('MQTT_RECONNECT_PERIOD', 5000, 1000),
    },
    eviqo: {
      email: process.env.EVIQO_EMAIL || '',
      password: process.env.EVIQO_PASSWORD || '',
    },
    topicPrefix: process.env.EVIQO_TOPIC_PREFIX || 'eviqo',
    discoveryPrefix: process.env.HASS_DISCOVERY_PREFIX || 'homeassistant',
    pollInterval: intEnv('EVIQO_POLL_INTERVAL', 30000, 1000),
    logLevel: (process.env.EVIQO_LOG_LEVEL as GatewayConfig['logLevel']) || 'info',
    // 24 hours default, 0 disables
    wsReconnectInterval: intEnv('EVIQO_WS_RECONNECT_INTERVAL', 86400000, 60000, true),
    deviceRotateInterval: intEnv('EVIQO_ROTATE_INTERVAL', 3000, 1000, true),
    deviceRotateIdleInterval: intEnv('EVIQO_ROTATE_IDLE_INTERVAL', 10000, 1000),
    publishMinInterval: intEnv('EVIQO_PUBLISH_MIN_INTERVAL', 5000, 0),
    rotateRefreshPage: (process.env.EVIQO_ROTATE_REFRESH_PAGE || 'true').toLowerCase() !== 'false',
  };

  // Validate required configuration
  if (!config.eviqo.email || !config.eviqo.password) {
    throw new Error('EVIQO_EMAIL and EVIQO_PASSWORD environment variables are required');
  }

  return config;
}
