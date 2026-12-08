#include <WiFi.h>
#include <WiFiUdp.h>
#include <ESPmDNS.h>
#include <SPI.h>
#include <Wire.h>
#include <MFRC522.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <esp_system.h>
#include <atomic>
#include <esp_arduino_version.h>
#include "config.h"
#include "DoorState.h"

struct MqttPacket { char suffix[64]; char payload[768]; };
QueueHandle_t outgoingQueue, incomingQueue;
std::atomic<bool> brokerOnline{false};
std::atomic<bool> stateRequested{false};
WiFiClient network;
WiFiUDP discoveryUdp;
PubSubClient mqtt(network);
IPAddress brokerIp;
uint16_t brokerPort = MQTT_PORT;
MFRC522 rfid(PIN_RFID_SS, PIN_RFID_RST);
Adafruit_SSD1306 oled(128, 64, &Wire, -1);
bool oledReady = false, readerReady = false;
byte rfidVersion = 0;
DoorState door(DOOR_ALARM_MS, UNLOCK_WINDOW_MS);
bool lastRawSwitch = false;
uint32_t lastSwitchNotifyAt = 0;
uint32_t lastStateAt = 0, lastDisplayAt = 0;
uint32_t bootId = 0, sequence = 0, requestAt = 0, enrollAt = 0;
String pendingId, pendingUid, enrollId;
String lastScannedUid;
uint32_t lastScannedAt = 0;
String screenTitle, screenName;
uint32_t screenAt = 0, soundAt = 0;
int screenIcon = 0, soundMode = 0;
uint32_t activeBuzzerFreq = 0;

String topic(const char *suffix) { return String(MQTT_PREFIX) + "/" + suffix; }
String nextId() {
  char id[32];
  snprintf(id, sizeof(id), "%08lx-%lu", (unsigned long)bootId, (unsigned long)++sequence);
  return String(id);
}
bool publishJson(const char *suffix, const JsonDocument &doc) {
  if (!brokerOnline || !outgoingQueue) return false;
  MqttPacket packet{};
  strlcpy(packet.suffix, suffix, sizeof(packet.suffix));
  if (measureJson(doc) >= sizeof(packet.payload)) return false;
  serializeJson(doc, packet.payload, sizeof(packet.payload));
  return xQueueSend(outgoingQueue, &packet, 0) == pdTRUE;
}
void stateUpdate() {
  JsonDocument doc;
  bool rawPressed = digitalRead(PIN_SWITCH) == LOW;
  doc["door_closed"] = door.closed;
  doc["switch_pressed"] = rawPressed;
  doc["locked"] = door.locked;
  doc["servo_us"] = door.locked ? SERVO_LOCK_US : SERVO_UNLOCK_US;
  doc["alarm"] = door.alarm;
  doc["buzzer_on"] = activeBuzzerFreq > 0;
  doc["enrolling"] = enrollId.length() > 0;
  doc["reader_ready"] = readerReady;
  doc["rfid_version"] = rfidVersion;
  doc["oled_ready"] = oledReady;
  doc["last_uid"] = lastScannedUid;
  doc["last_uid_age_s"] = lastScannedUid.length() ? static_cast<long>((millis() - lastScannedAt) / 1000) : -1;
  doc["ip"] = WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString() : "";
  doc["rssi"] = WiFi.RSSI();
  doc["uptime_s"] = millis() / 1000;
  publishJson("state", doc);
  lastStateAt = millis();
}
void setLock(bool value) {
  door.locked = value;
  uint32_t micros = value ? SERVO_LOCK_US : SERVO_UNLOCK_US;
  uint32_t duty = micros * 65535UL / 20000UL;
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(PIN_SERVO, duty);
#else
  ledcWrite(0, duty);
#endif
  Serial.printf("SERVO -> %s (%lu us)\n", value ? "KUNCI" : "BUKA", (unsigned long)micros);
  stateUpdate();
}
void buzz(bool on, uint32_t freq = BUZZER_FREQ_HZ) {
  uint32_t target = on ? freq : 0;
  if (target == activeBuzzerFreq) return;
  activeBuzzerFreq = target;
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWriteTone(PIN_BUZZER, target);
#else
  ledcWriteTone(1, target);
#endif
}
void playSound(int mode) { soundMode = mode; soundAt = millis(); }
void updateSound() {
  uint32_t elapsed = millis() - soundAt;
  bool on = false;
  if (door.alarm) on = (millis() - door.openedAt) % 350 < 250;
  else if (soundMode == 1) on = elapsed < 90 || (elapsed >= 170 && elapsed < 260);
  else if (soundMode == 2) on = elapsed < 450 || (elapsed >= 600 && elapsed < 1050);
  else if (soundMode == 3) on = elapsed < 70;
  if (elapsed > 1100) soundMode = 0;
  buzz(on);
}
void showMessage(const String &title, const String &name, int icon) {
  screenTitle = title; screenName = name; screenIcon = icon; screenAt = millis();
}
void publishRfidSensor(const String &uid, const String &cardType, const char *mode) {
  JsonDocument doc;
  doc["uid"] = uid;
  doc["type"] = cardType;
  doc["mode"] = mode;
  doc["switch_pressed"] = digitalRead(PIN_SWITCH) == LOW;
  doc["door_closed"] = door.closed;
  doc["locked"] = door.locked;
  publishJson("sensor/rfid", doc);
}
void accessEvent(const String &id, const String &uid, bool allowed, const char *reason) {
  JsonDocument doc;
  doc["id"] = id; doc["uid"] = uid; doc["allowed"] = allowed; doc["reason"] = reason;
  publishJson("access/event", doc);
}
void deny(const String &id, const String &uid, const char *reason) {
  showMessage("AKSES DITOLAK", reason, 2); playSound(2);
  accessEvent(id, uid, false, reason);
}
void enrollmentEvent(const String &id, const char *status, const String &uid = "") {
  JsonDocument doc; doc["id"] = id; doc["status"] = status; doc["uid"] = uid;
  publishJson("enroll/event", doc);
}
void clearEnrollment(const char *status) {
  if (enrollId.length()) enrollmentEvent(enrollId, status);
  enrollId = ""; stateUpdate();
}
void handleCommand(char *incomingTopic, byte *payload, unsigned int length) {
  JsonDocument doc;
  if (deserializeJson(doc, payload, length)) return;
  String incoming(incomingTopic), id = doc["id"] | "";
  if (incoming == topic("access/decision")) {
    if (!pendingId.length() || id != pendingId || String(doc["uid"] | "") != pendingUid) return;
    if (millis() - requestAt >= 3000) return;
    bool allowed = doc["allowed"].is<bool>() && doc["allowed"].as<bool>();
    if (allowed && door.closed && door.locked && !door.alarm && !enrollId.length()) {
      door.unlock(millis()); setLock(false);
      showMessage("AKSES DITERIMA", doc["name"] | "Pemilik kartu", 1); playSound(1);
      accessEvent(pendingId, pendingUid, true, "whitelist");
    } else deny(pendingId, pendingUid, allowed ? "pintu_sibuk" : "tidak_terdaftar");
    pendingId = ""; pendingUid = "";
  } else if (incoming == topic("enroll/command")) {
    String action = doc["action"] | "";
    if (action == "cancel" && id == enrollId) { clearEnrollment("cancelled"); return; }
    if (action != "start" || id.length() != 24) return;
    if (id == enrollId) return; // QoS 1 duplicates must not reset the deadline.
    if (!door.closed || !door.locked || door.alarm || pendingId.length() || enrollId.length()) {
      enrollmentEvent(id, "busy"); return;
    }
    enrollId = id; enrollAt = millis();
    showMessage("DAFTAR KARTU", "Tempelkan kartu", 0); stateUpdate();
  }
}
void updateDoor() {
  bool rawPressed = digitalRead(PIN_SWITCH) == LOW;
  bool wasClosed = door.closed, wasLocked = door.locked, wasAlarm = door.alarm;
  bool rawChanged = false;
  if (rawPressed != lastRawSwitch && millis() - lastSwitchNotifyAt >= 80) {
    lastRawSwitch = rawPressed;
    lastSwitchNotifyAt = millis();
    rawChanged = true;
    Serial.println(rawPressed ? "SWITCH: TERTEKAN (LOW)" : "SWITCH: TIDAK TERTEKAN (HIGH)");
  }
  door.update(rawPressed, millis());
  if (wasClosed != door.closed) {
    if (!door.closed && enrollId.length()) clearEnrollment("cancelled");
    if (door.closed) { soundMode = 0; buzz(false); screenAt = 0; }
    Serial.println(door.closed ? "DOOR CLOSED" : "DOOR OPEN");
  }
  if (wasLocked != door.locked) setLock(door.locked);
  else if (rawChanged || wasClosed != door.closed || wasAlarm != door.alarm) stateUpdate();
}
void scanCard() {
  if (pendingId.length() || !readerReady) return;
  if (!rfid.PICC_IsNewCardPresent() || !rfid.PICC_ReadCardSerial()) return;
  String uid;
  for (byte i = 0; i < rfid.uid.size; i++) {
    if (rfid.uid.uidByte[i] < 16) uid += "0";
    uid += String(rfid.uid.uidByte[i], HEX);
  }
  uid.toUpperCase();
  String cardType = String(rfid.PICC_GetTypeName(rfid.PICC_GetType(rfid.uid.sak)));
  rfid.PICC_HaltA(); rfid.PCD_StopCrypto1();
  lastScannedUid = uid; lastScannedAt = millis();
  const char *mode = enrollId.length() ? "enroll" : (!door.closed || !door.locked || door.alarm ? "busy" : "access");
  Serial.printf("RFID UID: %s (%s) | mode=%s\n", uid.c_str(), cardType.c_str(), mode);
  publishRfidSensor(uid, cardType, mode);
  if (enrollId.length()) {
    if (millis() - enrollAt >= 60000) { clearEnrollment("expired"); return; }
    enrollmentEvent(enrollId, "captured", uid);
    enrollId = ""; showMessage("KARTU TERBACA", "Simpan lewat web", 1); playSound(3); stateUpdate();
    return; // Enrollment must never unlock the door.
  }
  String id = nextId();
  if (!door.closed || !door.locked || door.alarm) { deny(id, uid, "pintu_sibuk"); return; }
  if (!brokerOnline.load()) { deny(id, uid, "server_offline"); return; }
  pendingId = id; pendingUid = uid; requestAt = millis();
  JsonDocument doc; doc["id"] = id; doc["uid"] = uid;
  if (!publishJson("access/request", doc)) {
    pendingId = ""; deny(id, uid, "kirim_gagal");
  } else showMessage("MEMERIKSA", "Tunggu sebentar", 0);
}
void drawScreen() {
  if (!oledReady || millis() - lastDisplayAt < 120) return;
  lastDisplayAt = millis();
  String title, name; int icon = 0;
  if (door.alarm) { title = "TUTUP PINTU!"; name = "Privasi ruangan"; icon = 3; }
  else if (enrollId.length()) { title = "DAFTAR KARTU"; name = "Tempelkan kartu"; }
  else if (screenAt && millis() - screenAt < 2500) { title = screenTitle; name = screenName; icon = screenIcon; }
  else { title = door.closed ? (door.locked ? "PINTU TERKUNCI" : "SILAKAN MASUK") : "PINTU TERBUKA"; name = readerReady ? "Tempelkan kartu" : "Periksa RC522"; }
  oled.clearDisplay(); oled.setTextColor(SSD1306_WHITE); oled.setTextSize(1); oled.setTextWrap(false);
  if (icon == 1) { oled.drawCircle(15, 15, 12, SSD1306_WHITE); oled.drawLine(8, 15, 13, 20, 1); oled.drawLine(13, 20, 23, 9, 1); }
  else if (icon == 2) { oled.drawCircle(15, 15, 12, 1); oled.drawLine(9, 9, 21, 21, 1); oled.drawLine(21, 9, 9, 21, 1); }
  else if (icon == 3) { oled.drawTriangle(15, 1, 1, 27, 29, 27, 1); oled.setCursor(13, 10); oled.print("!"); }
  else { oled.drawRoundRect(4, 4, 22, 22, 4, 1); oled.setCursor(9, 12); oled.print("ID"); }
  oled.setCursor(36, 10); oled.print(door.alarm ? "WARNING" : "SMART DOOR");
  oled.setCursor(0, 32); oled.print(title);
  // Two lines, up to 40 ASCII characters, for the owner's name.
  oled.setCursor(0, 43); oled.print(name.substring(0, 21));
  oled.setCursor(0, 53); oled.print(name.substring(21, 40));
  oled.setCursor(104, 0); oled.print(brokerOnline.load() ? "NET" : "OFF"); oled.display();
}
void onNetworkMessage(char *incomingTopic, byte *payload, unsigned int length) {
  if (length >= 768) return;
  MqttPacket packet{};
  strlcpy(packet.suffix, incomingTopic, sizeof(packet.suffix));
  memcpy(packet.payload, payload, length);
  xQueueSend(incomingQueue, &packet, 0);
}
bool checkDiscoveryBeacon(IPAddress &outIp, uint16_t &outPort) {
  int len = discoveryUdp.parsePacket();
  if (len <= 0 || len >= 128) {
    if (len > 0) discoveryUdp.flush();
    return false;
  }
  char buf[128];
  int n = discoveryUdp.read(buf, sizeof(buf) - 1);
  if (n <= 0) return false;
  buf[n] = '\0';
  String expected = String("SMARTDOOR_BROKER|") + MQTT_PREFIX + "|";
  String msg(buf);
  if (!msg.startsWith(expected)) return false;
  int parsedPort = msg.substring(expected.length()).toInt();
  if (parsedPort < 1 || parsedPort > 65535) parsedPort = MQTT_PORT;
  IPAddress sender = discoveryUdp.remoteIP();
  if (sender == IPAddress(0, 0, 0, 0)) return false;
  outIp = sender;
  outPort = static_cast<uint16_t>(parsedPort);
  return true;
}
void networkTask(void *) {
  uint32_t lastWifiTry = 0, lastMqttTry = 0, lastMdnsTry = 0;
  bool wifiWasConnected = false;
  bool mdnsReady = false;
  if (!brokerIp.fromString(MQTT_HOST)) brokerIp = IPAddress(0, 0, 0, 0);
  if (brokerIp != IPAddress(0, 0, 0, 0)) mqtt.setServer(brokerIp, brokerPort);
  for (;;) {
    uint32_t now = millis();
    if (WiFi.status() != WL_CONNECTED) {
      if (wifiWasConnected) {
        wifiWasConnected = false;
        discoveryUdp.stop();
        if (mdnsReady) { MDNS.end(); mdnsReady = false; }
        Serial.println("WiFi DISCONNECTED");
      }
      brokerOnline = false;
      if (now - lastWifiTry >= 10000) {
        lastWifiTry = now;
        Serial.printf("Menghubungkan WiFi: %s...\n", WIFI_SSID);
        WiFi.reconnect();
      }
    } else {
      if (!wifiWasConnected) {
        wifiWasConnected = true;
        discoveryUdp.begin(MQTT_DISCOVERY_PORT);
        mdnsReady = MDNS.begin("smartdoor-esp32");
        lastMqttTry = 0;
        lastMdnsTry = 0;
        Serial.printf("WiFi CONNECTED | IP: %s | RSSI: %d dBm\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
      }
      if (mqtt.connected()) {
        while (discoveryUdp.parsePacket() > 0) discoveryUdp.flush();
      } else {
        IPAddress foundIp;
        uint16_t foundPort = MQTT_PORT;
        if (checkDiscoveryBeacon(foundIp, foundPort)) {
          if (foundIp != brokerIp || foundPort != brokerPort) {
            brokerIp = foundIp;
            brokerPort = foundPort;
            mqtt.setServer(brokerIp, brokerPort);
            lastMqttTry = 0;
            Serial.printf("AUTO-DISCOVER (UDP) -> Broker %s:%u\n", brokerIp.toString().c_str(), brokerPort);
          }
        } else if (mdnsReady && (lastMdnsTry == 0 || now - lastMdnsTry >= 10000)) {
          lastMdnsTry = now;
          IPAddress mdnsIp = MDNS.queryHost(MQTT_MDNS_HOST, 1000);
          if (mdnsIp != IPAddress(0, 0, 0, 0) && mdnsIp != brokerIp) {
            brokerIp = mdnsIp;
            brokerPort = MQTT_PORT;
            mqtt.setServer(brokerIp, brokerPort);
            lastMqttTry = 0;
            Serial.printf("AUTO-DISCOVER (mDNS %s.local) -> Broker %s:%u\n", MQTT_MDNS_HOST, brokerIp.toString().c_str(), brokerPort);
          }
        }
        if (brokerIp != IPAddress(0, 0, 0, 0) && (lastMqttTry == 0 || now - lastMqttTry >= 4000)) {
          lastMqttTry = now;
          String clientId = "smartdoor-esp32-" + String(bootId, HEX);
          if (mqtt.connect(clientId.c_str(), MQTT_USERNAME, MQTT_PASSWORD,
                           topic("availability").c_str(), 1, true, "{\"online\":false}")) {
            mqtt.subscribe(topic("access/decision").c_str(), 1);
            mqtt.subscribe(topic("enroll/command").c_str(), 1);
            mqtt.publish(topic("availability").c_str(), "{\"online\":true}", true);
            stateRequested = true;
            Serial.printf("MQTT CONNECTED -> %s:%u\n", brokerIp.toString().c_str(), brokerPort);
          } else {
            Serial.printf("MQTT ERROR (%s:%u): %d (menunggu auto-discover...)\n", brokerIp.toString().c_str(), brokerPort, mqtt.state());
          }
        }
      }
      mqtt.loop(); brokerOnline = mqtt.connected();
    }
    MqttPacket packet;
    for (int i = 0; i < 4 && xQueueReceive(outgoingQueue, &packet, 0) == pdTRUE; i++) {
      if (brokerOnline) mqtt.publish(topic(packet.suffix).c_str(), packet.payload, false);
    }
    vTaskDelay(pdMS_TO_TICKS(5));
  }
}
void setup() {
  Serial.begin(115200);
  delay(300);
  bootId = esp_random();
  pinMode(PIN_SWITCH, INPUT_PULLUP);
  lastRawSwitch = digitalRead(PIN_SWITCH) == LOW;
  door.begin(lastRawSwitch, millis());
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcAttach(PIN_SERVO, 50, 16);
  ledcAttach(PIN_BUZZER, BUZZER_FREQ_HZ, 8);
  ledcWriteTone(PIN_BUZZER, 0);
#else
  ledcSetup(0, 50, 16); ledcAttachPin(PIN_SERVO, 0);
  ledcSetup(1, BUZZER_FREQ_HZ, 8); ledcAttachPin(PIN_BUZZER, 1);
  ledcWriteTone(1, 0);
#endif
  setLock(true);
  Wire.begin(PIN_OLED_SDA, PIN_OLED_SCL);
  Wire.beginTransmission(OLED_ADDRESS);
  oledReady = Wire.endTransmission() == 0 && oled.begin(SSD1306_SWITCHCAPVCC, OLED_ADDRESS);
  SPI.begin(18, 19, 23, PIN_RFID_SS); rfid.PCD_Init();
  rfidVersion = rfid.PCD_ReadRegister(MFRC522::VersionReg);
  readerReady = rfidVersion != 0 && rfidVersion != 0xFF;
  Serial.printf("RC522 version: 0x%02X (%s) | OLED: %s | Switch: %s\n",
                rfidVersion, readerReady ? "OK" : "ERROR",
                oledReady ? "OK" : "ERROR",
                lastRawSwitch ? "TERTEKAN (LOW)" : "TIDAK TERTEKAN (HIGH)");
  Serial.printf("Servo PWM -> LOCK: %d us | UNLOCK: %d us | Buzzer PWM: %d Hz (GPIO %d)\n",
                SERVO_LOCK_US, SERVO_UNLOCK_US, BUZZER_FREQ_HZ, PIN_BUZZER);
  network.setTimeout(1);
  mqtt.setCallback(onNetworkMessage);
  mqtt.setBufferSize(1024); mqtt.setSocketTimeout(1); mqtt.setKeepAlive(10);
  WiFi.mode(WIFI_STA); WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  outgoingQueue = xQueueCreate(12, sizeof(MqttPacket));
  incomingQueue = xQueueCreate(8, sizeof(MqttPacket));
  if (!outgoingQueue || !incomingQueue) { Serial.println("QUEUE ALLOCATION FAILED"); return; }
  xTaskCreate(networkTask, "mqtt-network", 6144, nullptr, 1, nullptr);
}
void loop() {
  updateDoor(); updateSound();
  MqttPacket packet;
  if (incomingQueue && xQueueReceive(incomingQueue, &packet, 0) == pdTRUE)
    handleCommand(packet.suffix, reinterpret_cast<byte *>(packet.payload), strlen(packet.payload));
  if (pendingId.length() && millis() - requestAt >= 3000) {
    deny(pendingId, pendingUid, "server_timeout"); pendingId = ""; pendingUid = "";
  }
  if (enrollId.length() && millis() - enrollAt >= 60000) clearEnrollment("expired");
  scanCard();
  if (brokerOnline.load() && (stateRequested.exchange(false) || millis() - lastStateAt >= 5000)) stateUpdate();
  updateDoor(); updateSound(); drawScreen(); delay(2);
}
