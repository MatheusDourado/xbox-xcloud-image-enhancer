// ==UserScript==
// @name         xCloud Image Filter — play.xbox.com (experimental)
// @namespace    xcloud-image-filter
// @version      10.2.4-play
// @description  Image treatment (WebGL2) for Xbox Cloud Gaming on play.xbox.com, bound directly to the stream video. Includes Better xCloud's canvas player by redphx (MIT).
// @license      MIT
// @match        https://play.xbox.com/*
// @run-at       document-start
// @noframes
// @grant        none
// @updateURL    none
// @downloadURL  none
// ==/UserScript==
"use strict";
// play.xbox.com host, part 1 (before Better xCloud's player classes and the treatment).
// The new site has no Better xCloud: this supplies the few names the reused WebGL2Player and the
// adapter (image-filter.js) read, and records the WebRTC connection for telemetry and Suavização.
const BxLogger = {info() {}, warning() {}, error: (tag, ...args) => console.warn('[BxImageFilter]', tag, ...args)};
// WebGL2Player asks for video.player.powerPreference; the adapter checks typeof for the others.
function getStreamPref(key) { return key === 'video.player.powerPreference' ? 'default' : undefined; }
// Same shape the adapter reads on the old site (STATES.currentStream.peerConnection). var: the adapter
// tests typeof STATES while it loads, before this scope's later declarations would exist.
var STATES = {currentStream: {peerConnection: null}};
(() => {
 const Native = window.RTCPeerConnection;
 if (typeof Native !== 'function' || Native.bxTracked) return;
 // The stream's connection is the one that receives a video track (WebRtcStreamV1 ontrack). Runs at
 // document-start, before the site's webrtc-adapter captures the constructor.
 class TrackedPeerConnection extends Native {
  // Takes the stream slot when none is open; a connection that receives a video track takes it over.
  constructor(...args) {
   super(...args);
   const current = STATES.currentStream.peerConnection;
   if (!current || current.connectionState === 'closed') STATES.currentStream.peerConnection = this;
   this.addEventListener('track', e => { if (e.track?.kind === 'video') STATES.currentStream.peerConnection = this; });
  }
 }
 TrackedPeerConnection.bxTracked = true;
 window.RTCPeerConnection = TrackedPeerConnection;
 if (window.webkitRTCPeerConnection === Native) window.webkitRTCPeerConnection = TrackedPeerConnection;
})();
// Stream resolution and "Impedir queda de resolução" (docs/play-xbox-com.md, medição de 2026-11-09 no Poco F7).
// The new site announces itself as android with its window size (807×394 on the Poco) and the server answers
// H.264 Baseline 3.1 in 720p. Declaring windows and 1920×1080 in POST /v5/sessions/cloud/play brings 1080p Main
// 4.2, as Better xCloud's stream.video.resolution does (getOsNameFromResolution: 1080p → windows, 1080p-hq → tizen).
// WebRtcStreamV1 then reports frameDecodedTimeMs = receiveTime + Δ totalDecodeTime / Δ framesDecoded (getStats) to
// the server, which drops 1080p to 720p within ~15 s at ~21 ms of decoding. With preventDrops the site's getStats
// sees at most 8 ms per decoded frame (Better xCloud's stream.video.preventResolutionDrops changes the same report
// inside the site's code). Our own telemetry reads the real values (realStats). Both settings are read when the
// session starts: a change applies to the next stream. Installed here, at document-start, before the site's code.
// Audit C11: the limit holds between any two reads, not only on the average since the start: each object queried
// (peer connection or receiver) keeps, per inbound stream, a virtual totalDecodeTime that grows by at most 8 ms per
// frame decoded since its previous read (monotonic, reset when the counters restart). preventDrops is latched by
// each object on its first read, so turning it on or off mid-game neither jumps the series nor acts before the next game.
var BxPlayStream = (() => {
 const CAP_MS = 8, OS = {'1080p': 'windows', '1080p-hq': 'tizen', '1440p': 'tizen'}, PLAY = /\/sessions\/cloud\/play(?:[?#]|$)/i;
 // request: what the last play request asked for; capAt/capCalls/realMs: the last report the cap changed.
 // qhd: what the 1440p request did on the data channels of the last session (dimensions rewritten, who sent the alias).
 const state = {request: null, capAt: 0, capCalls: 0, realMs: null, error: '', qhd: {dimensions: 0, alias: null}};
 // 1440p (experimental): the display declared to the server and the control-channel alias, as native clients send
 // them (xCloudNative, MIT: StreamProfile.kt, ChannelHandshake.kt). The service still chooses the stream.
 const QHD = {width: 2560, height: 1440, alias: '1440'}, DIMENSIONS = '/streaming/characteristics/dimensionschanged', ASK = 'userRequestedResolutionUpdate';
 // Per queried object: {on: preventDrops latched at its first read, streams: Map(stats id → {frames, real, out})}.
 const sessions = new WeakMap();
 // Current userscript settings (empty object before they load).
 const prefs = () => window.BxImageFilter?.settings || {};
 // True for a fetch Request object.
 const isRequest = v => typeof Request === 'function' && v instanceof Request;
 // Body (JSON text) and x-ms-device-info (JSON text or null) of the play request, declaring osName.
 function rewritePlay(body, deviceInfo, osName, width = 1920, height = 1080) {
  const result = {body, deviceInfo, from: null};
  try {
   const o = JSON.parse(body);
   if (o?.settings && typeof o.settings === 'object') { result.from = o.settings.osName ?? null; o.settings.osName = osName; result.body = JSON.stringify(o); }
  } catch {}
  try {
   const o = JSON.parse(deviceInfo);
   if (o?.dev && typeof o.dev === 'object') {
    o.dev.os = {...o.dev.os, name: osName, ver: '22631.2715', platform: 'desktop'};
    o.dev.hw = {...o.dev.hw, make: 'Microsoft', model: 'Surface Pro'};
    o.dev.displayInfo = {dimensions: {widthInPixels: width, heightInPixels: height}, pixelDensity: {dpiX: 1, dpiY: 1}};
    o.dev.browser = {browserName: 'chrome', browserVersion: '130.0'};
    result.deviceInfo = JSON.stringify(o);
   }
  } catch {}
  return result;
 }
 // The report with each inbound video totalDecodeTime limited to capMs per frame decoded since the previous read of
 // the same stream (streams: Map kept by the caller; a new Map each call caps the totals since the start). The copy
 // is made only when a value changes. realMs: the real decoding time per frame over the last interval that was capped.
 function capReport(report, capMs = CAP_MS, streams = new Map()) {
  const out = new Map();let realMs = null, changed = false;
  report.forEach((v, k) => {
   if (v?.type === 'inbound-rtp' && (v.kind ?? v.mediaType) === 'video' && v.framesDecoded > 0 && typeof v.totalDecodeTime === 'number') {
    const id = v.id ?? k, s = streams.get(id), frames = v.framesDecoded, real = v.totalDecodeTime;
    let total;
    if (!s || frames < s.frames || real < s.real) {
     // First read or restarted counters: the totals since the start, capped as a whole.
     total = Math.min(real, frames * capMs / 1000);
     if (total < real) realMs = real / frames * 1000;
     streams.set(id, {frames, real, out: total});
    } else {
     const df = frames - s.frames, dt = real - s.real, step = Math.min(dt, df * capMs / 1000);
     if (step < dt && df > 0) realMs = dt / df * 1000;
     total = s.out + step;s.frames = frames;s.real = real;s.out = total;
    }
    if (total !== real) { v = {...v, totalDecodeTime: total};changed = true; }
   }
   out.set(k, v);
  });
  return {report: changed ? out : report, realMs};
 }
 // Native getStats per patched prototype: realStats calls it, so the adapter never sees the capped values.
 const natives = new Map();
 // Patches proto.getStats to cap decode time when preventDrops is on; keeps the native in natives.
 function wrapStats(proto) {
  const current = proto?.getStats;
  if (typeof current !== 'function') return;
  const native = current.bxNative || current;
  natives.set(proto, native);
  if (current.bxNative) return;
  // Not async: keeps length 0 and the legacy callback form, which webrtc-adapter tells apart by both.
  const getStats = function getStats() {
   const result = native.apply(this, arguments);
   if (typeof result?.then !== 'function' || this == null || typeof this !== 'object') return result;
   let session = sessions.get(this);
   if (!session) { session = {on: prefs().preventDrops === true, streams: new Map()};sessions.set(this, session); }
   if (!session.on) return result;
   return result.then(report => {
    try {
     const c = capReport(report, CAP_MS, session.streams);
     if (c.realMs !== null) { state.capAt = Date.now();state.capCalls++;state.realMs = c.realMs; }
     return c.report;
    } catch (error) { state.error = String(error); return report; }
   });
  };
  getStats.bxNative = native;
  proto.getStats = getStats;
 }
 // getStats of target through the native method, bypassing the cap.
 function realStats(target) {
  for (const [proto, native] of natives) if (proto.isPrototypeOf(target)) return native.call(target);
  return target.getStats();
 }
 // Sends the play request with osName and display rewritten in body and x-ms-device-info; unchanged on error.
 async function playRequest(self, input, init, resolution, osName) {
  const req = isRequest(input) ? input : null;
  try {
   const body = init?.body != null ? init.body : req ? await req.clone().text() : null;
   if (typeof body !== 'string') return nativeFetch.call(self, input, init);
   const headers = new Headers(init?.headers || req?.headers || undefined);
   const qhd = resolution === '1440p';
   const r = qhd ? rewritePlay(body, headers.get('x-ms-device-info'), osName, QHD.width, QHD.height) : rewritePlay(body, headers.get('x-ms-device-info'), osName);
   state.qhd = {dimensions: 0, alias: null};
   if (r.deviceInfo != null) headers.set('x-ms-device-info', r.deviceInfo);
   state.request = {at: Date.now(), resolution, osName, from: r.from, header: r.deviceInfo != null, preventDrops: prefs().preventDrops === true};
   const options = {...init, body: r.body, headers};
   return req ? nativeFetch.call(self, new Request(req, options)) : nativeFetch.call(self, input, options);
  } catch (error) { state.error = String(error); return nativeFetch.call(self, input, init); }
 }
 const nativeFetch = window.fetch?.bxNative || window.fetch;
 if (typeof nativeFetch === 'function' && !window.fetch.bxNative) {
  // fetch wrapper: a POST to /sessions/cloud/play goes through playRequest when a stream resolution is set.
  const fetch = function fetch(input, init) {
   const resolution = prefs().streamResolution, osName = OS[resolution];
   if (osName) {
    const url = typeof input === 'string' ? input : input?.url ?? String(input);
    const method = String(init?.method || (isRequest(input) ? input.method : 'GET')).toUpperCase();
    if (method === 'POST' && PLAY.test(url)) return playRequest(this, input, init, resolution, osName);
   }
   return nativeFetch.apply(this, arguments);
  };
  fetch.bxNative = nativeFetch;
  window.fetch = fetch;
 }
 // A text message leaving a data channel, for 1440p: the display dimensions on 'message' and the resolution alias on
 // 'control'. kind: 'dimensions' or 'alias' when it was one of them (null otherwise, data untouched).
 function rewriteChannel(label, data) {
  try {
   if (label === 'message' && data.includes(DIMENSIONS)) {
    const o = JSON.parse(data);
    if (o.target === DIMENSIONS && typeof o.content === 'string') {
     const c = {...JSON.parse(o.content), preferredWidth: QHD.width, preferredHeight: QHD.height, safeAreaLeft: 0, safeAreaTop: 0, safeAreaRight: QHD.width, safeAreaBottom: QHD.height, supportsCustomResolution: true};
     return {kind: 'dimensions', data: JSON.stringify({...o, content: JSON.stringify(c)})};
    }
   } else if (label === 'control' && data.includes(ASK)) {
    const o = JSON.parse(data);
    if (o.message === ASK) return {kind: 'alias', data: JSON.stringify({...o, resolutionAlias: QHD.alias})};
   }
  } catch {}
  return {kind: null, data};
 }
 const channelProto = window.RTCDataChannel?.prototype, nativeSend = channelProto?.send?.bxNative || channelProto?.send;
 if (typeof nativeSend === 'function' && !channelProto.send.bxNative) {
  // asked: control channels that already carried the alias; wanted: dimensions went out and the alias is still owed.
  const asked = new WeakSet();let control = null, wanted = false;
  // RTCDataChannel.send wrapper for 1440p: rewrites dimensions/alias messages and sends the alias if the site did not.
  const send = function send(data) {
   if (prefs().streamResolution !== '1440p' || this == null) return nativeSend.apply(this, arguments);
   const label = this.label;if (label === 'control') control = this;
   const r = typeof data === 'string' ? rewriteChannel(label, data) : {kind: null, data};
   const result = nativeSend.call(this, r.data);
   try {
    if (r.kind === 'dimensions') { state.qhd.dimensions++;wanted = true; }
    if (r.kind === 'alias') { asked.add(this);state.qhd.alias = 'site';wanted = false; }
    // The site sent no request of its own: ours follows the dimensions, once per control channel.
    // A control channel that already carried it is the previous session's: wait for the new one.
    if (wanted && control && control.readyState === 'open' && !asked.has(control)) {
     wanted = false;asked.add(control);nativeSend.call(control, JSON.stringify({message: ASK, resolutionAlias: QHD.alias}));state.qhd.alias = 'own';
    }
   } catch (error) { state.error = String(error); }
   return result;
  };
  send.bxNative = nativeSend;
  channelProto.send = send;
 }
 // The prototype that owns getStats: the native one, under TrackedPeerConnection above.
 const owner = proto => { while (proto && !Object.prototype.hasOwnProperty.call(proto, 'getStats')) proto = Object.getPrototypeOf(proto); return proto; };
 wrapStats(owner(window.RTCPeerConnection?.prototype));
 wrapStats(owner(window.RTCRtpReceiver?.prototype));
 // For the panel and the measurement: the settings, what the last session asked for and whether the cap is acting.
 function info() {
  const s = prefs();
  return {resolution: s.streamResolution ?? null, preventDrops: s.preventDrops === true, request: state.request && {...state.request},
   capActive: Date.now() - state.capAt < 5000, capMs: CAP_MS, realDecodeMs: state.realMs, capCalls: state.capCalls, qhd: {...state.qhd}, error: state.error || null};
 }
 return {CAP_MS, OS, state, rewritePlay, rewriteChannel, capReport, realStats, info};
})();
class BaseStreamPlayer {logTag;playerType;elementType;$video;options = {processing: "usm",sharpness: 0,brightness: 1,contrast: 1,saturation: 1};isStopped = !1;constructor(playerType, elementType, $video, logTag) {this.playerType = playerType, this.elementType = elementType, this.$video = $video, this.logTag = logTag;}init() {BxLogger.info(this.logTag, "Initialize");}updateOptions(newOptions, refresh = !1) {this.options = Object.assign(this.options, newOptions), refresh && this.refreshPlayer();}}
class BaseCanvasPlayer extends BaseStreamPlayer {$canvas;targetFps = 60;frameInterval = 0;lastFrameTime = 0;animFrameId = null;frameCallback;boundDrawFrame;constructor(playerType, $video, logTag) {super(playerType, "canvas", $video, logTag);let $canvas = document.createElement("canvas");$canvas.width = $video.videoWidth, $canvas.height = $video.videoHeight, this.$canvas = $canvas, $video.insertAdjacentElement("afterend", this.$canvas);let frameCallback;if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) {let $video2 = this.$video;frameCallback = $video2.requestVideoFrameCallback.bind($video2);} else frameCallback = window.requestAnimationFrame.bind(window);this.frameCallback = frameCallback, this.boundDrawFrame = this.drawFrame.bind(this);}async init() {super.init(), await this.setupShaders(), this.setupRendering();}setTargetFps(target) {this.targetFps = target, this.lastFrameTime = 0, this.frameInterval = target ? Math.floor(1000 / target) : 0;}getCanvas() {return this.$canvas;}destroy() {if (BxLogger.info(this.logTag, "Destroy"), this.isStopped = !0, this.animFrameId) {if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) this.$video.cancelVideoFrameCallback(this.animFrameId);else cancelAnimationFrame(this.animFrameId);this.animFrameId = null;}if (this.$canvas.isConnected) this.$canvas.remove();this.$canvas.width = 1, this.$canvas.height = 1;}toFilterId(processing) {return processing === "cas" ? 2 : 1;}shouldDraw() {if (this.targetFps >= 60) return !0;else if (this.targetFps === 0) return !1;let currentTime = performance.now();if (currentTime - this.lastFrameTime < this.frameInterval) return !1;return this.lastFrameTime = currentTime, !0;}drawFrame() {if (this.isStopped) return;if (this.animFrameId = this.frameCallback(this.boundDrawFrame), !this.shouldDraw()) return;this.updateFrame();}setupRendering() {this.animFrameId = this.frameCallback(this.boundDrawFrame);}}
class WebGL2Player extends BaseCanvasPlayer {gl = null;resources = [];program = null;constructor($video) {super("webgl2", $video, "WebGL2Player");}updateCanvas() {console.log("updateCanvas", this.options);let gl = this.gl, program = this.program, filterId = this.toFilterId(this.options.processing);gl.uniform2f(gl.getUniformLocation(program, "iResolution"), this.$canvas.width, this.$canvas.height), gl.uniform1i(gl.getUniformLocation(program, "filterId"), filterId), gl.uniform1i(gl.getUniformLocation(program, "qualityMode"), this.options.processingMode === "quality" ? 1 : 0), gl.uniform1f(gl.getUniformLocation(program, "sharpenFactor"), this.options.sharpness / (this.options.processingMode === "quality" ? 1 : 1.2)), gl.uniform1f(gl.getUniformLocation(program, "brightness"), this.options.brightness / 100), gl.uniform1f(gl.getUniformLocation(program, "contrast"), this.options.contrast / 100), gl.uniform1f(gl.getUniformLocation(program, "saturation"), this.options.saturation / 100);}updateFrame() {let gl = this.gl;gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, this.$video), gl.drawArrays(gl.TRIANGLES, 0, 3);}async setupShaders() {let gl = this.$canvas.getContext("webgl2", {isBx: !0,antialias: !1,alpha: !1,depth: !1,preserveDrawingBuffer: !1,stencil: !1,desynchronized: globalThis.BxImageFilter?.settings?.desynchronized === !0,powerPreference: getStreamPref("video.player.powerPreference")});this.gl = gl, gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferWidth);let vShader = gl.createShader(gl.VERTEX_SHADER);gl.shaderSource(vShader, `#version 300 es
in vec4 position;void main() {gl_Position = position;}`), gl.compileShader(vShader);let fShader = gl.createShader(gl.FRAGMENT_SHADER);gl.shaderSource(fShader, `#version 300 es
precision mediump float;uniform sampler2D data;uniform vec2 iResolution;const int FILTER_UNSHARP_MASKING = 1;const int FILTER_CAS = 2;const float CAS_CONTRAST_PEAK = 0.8 * -3.0 + 8.0;const vec3 LUMINOSITY_FACTOR = vec3(0.299, 0.587, 0.114);uniform int filterId;uniform bool qualityMode;uniform float sharpenFactor;uniform float brightness;uniform float contrast;uniform float saturation;out vec4 fragColor;vec3 clarityBoost(sampler2D tex, vec2 coord, vec3 e) {vec2 texelSize = 1.0 / iResolution.xy;vec3 b = texture(tex, coord + texelSize * vec2(0, 1)).rgb;vec3 d = texture(tex, coord + texelSize * vec2(-1, 0)).rgb;vec3 f = texture(tex, coord + texelSize * vec2(1, 0)).rgb;vec3 h = texture(tex, coord + texelSize * vec2(0, -1)).rgb;vec3 a;vec3 c;vec3 g;vec3 i;if (filterId == FILTER_UNSHARP_MASKING || qualityMode) {a = texture(tex, coord + texelSize * vec2(-1, 1)).rgb;c = texture(tex, coord + texelSize * vec2(1, 1)).rgb;g = texture(tex, coord + texelSize * vec2(-1, -1)).rgb;i = texture(tex, coord + texelSize * vec2(1, -1)).rgb;}if (filterId == FILTER_UNSHARP_MASKING) {vec3 gaussianBlur = (a + c + g + i) * 1.0 + (b + d + f + h) * 2.0 + e * 4.0;gaussianBlur /= 16.0;return e + (e - gaussianBlur) * sharpenFactor / 3.0;}vec3 minRgb = min(min(min(d, e), min(f, b)), h);vec3 maxRgb = max(max(max(d, e), max(f, b)), h);if (qualityMode) {minRgb += min(min(a, c), min(g, i));maxRgb += max(max(a, c), max(g, i));}vec3 reciprocalMaxRgb = 1.0 / maxRgb;vec3 amplifyRgb = clamp(min(minRgb, 2.0 - maxRgb) * reciprocalMaxRgb, 0.0, 1.0);amplifyRgb = inversesqrt(amplifyRgb);vec3 weightRgb = -(1.0 / (amplifyRgb * CAS_CONTRAST_PEAK));vec3 reciprocalWeightRgb = 1.0 / (4.0 * weightRgb + 1.0);vec3 window = b + d + f + h;vec3 outColor = clamp((window * weightRgb + e) * reciprocalWeightRgb, 0.0, 1.0);return mix(e, outColor, sharpenFactor / 2.0);}void main() {vec2 uv = gl_FragCoord.xy / iResolution.xy;vec3 color = texture(data, uv).rgb;if (sharpenFactor > 0.0) {color = clarityBoost(data, uv, color);}color = mix(vec3(dot(color, LUMINOSITY_FACTOR)), color, saturation);color = contrast * (color - 0.5) + 0.5;color = brightness * color;fragColor = vec4(color, 1.0);}`), gl.compileShader(fShader);let program = gl.createProgram();if (this.program = program, gl.attachShader(program, vShader), gl.attachShader(program, fShader), gl.linkProgram(program), gl.useProgram(program), !gl.getProgramParameter(program, gl.LINK_STATUS)) console.error(`Link failed: ${gl.getProgramInfoLog(program)}`), console.error(`vs info-log: ${gl.getShaderInfoLog(vShader)}`), console.error(`fs info-log: ${gl.getShaderInfoLog(fShader)}`);this.updateCanvas();let buffer = gl.createBuffer();this.resources.push(buffer), gl.bindBuffer(gl.ARRAY_BUFFER, buffer), gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW), gl.enableVertexAttribArray(0), gl.vertexAttribPointer(0, 2, gl.FLOAT, !1, 0, 0);let texture = gl.createTexture();this.resources.push(texture), gl.bindTexture(gl.TEXTURE_2D, texture), gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !0), gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE), gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE), gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR), gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR), gl.uniform1i(gl.getUniformLocation(program, "data"), 0), gl.activeTexture(gl.TEXTURE0);}destroy() {super.destroy();let gl = this.gl;if (!gl) return;gl.getExtension("WEBGL_lose_context")?.loseContext(), gl.useProgram(null);for (let resource of this.resources)if (resource instanceof WebGLProgram) gl.deleteProgram(resource);else if (resource instanceof WebGLShader) gl.deleteShader(resource);else if (resource instanceof WebGLTexture) gl.deleteTexture(resource);else if (resource instanceof WebGLBuffer) gl.deleteBuffer(resource);this.gl = null;}refreshPlayer() {this.updateCanvas();}}
globalThis.BxBuild={"version": "6.7.12-imagefilter.10.2.4", "sourceSha256": "9551c95ee950ff314127e8e381e4f1eead8bad7296d9e668ef2f04580463247b"};
globalThis.BxShaders={"antialias": "#version 300 es\nprecision highp float;\nprecision highp sampler2D;\nuniform sampler2D source;\nuniform float amount;\nout vec4 fragColor;\n// Rec.709 luma of c.\nfloat luminance(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}\n// Outputs the source with high-contrast diagonal edges blended along the edge, weighted by amount.\nvoid main(){\n vec2 stepSize=1./vec2(textureSize(source,0)),uv=gl_FragCoord.xy*stepSize;\n vec3 center=texture(source,uv).rgb;\n float nw=luminance(texture(source,uv+vec2(-1,1)*stepSize).rgb);\n float ne=luminance(texture(source,uv+vec2(1,1)*stepSize).rgb);\n float sw=luminance(texture(source,uv+vec2(-1,-1)*stepSize).rgb);\n float se=luminance(texture(source,uv+vec2(1,-1)*stepSize).rgb);\n float mid=luminance(center),lo=min(mid,min(min(nw,ne),min(sw,se))),hi=max(mid,max(max(nw,ne),max(sw,se)));\n float contrast=hi-lo;\n // Directional post-process AA: only high-contrast slanted edges are blended.\n // Flat regions and axis-aligned edges retain their original samples.\n // Edge tangent: the diagonal gradient (ne+se-nw-sw, nw+ne-sw-se) turned 90 degrees, so the two\n // samples lie along the edge, not across it (v10.1: the y sign was mirrored, blurring across).\n vec2 direction=vec2(-(nw+ne-sw-se),ne+se-nw-sw);\n float major=max(abs(direction.x),abs(direction.y));\n float diagonal=min(abs(direction.x),abs(direction.y))/max(major,.00001);\n float weight=amount*smoothstep(.04,.15,contrast)*smoothstep(.05,.35,diagonal);\n if(weight<=0.){fragColor=vec4(center,1);return;}\n direction=direction/max(major,.00001)*stepSize;\n vec3 smoothColor=(texture(source,uv-direction*.5).rgb+texture(source,uv+direction*.5).rgb)*.5;\n // Clamp to the observed neighborhood to prevent new ringing.\n float smoothLum=luminance(smoothColor);\n if(smoothLum<lo||smoothLum>hi)smoothColor=center;\n fragColor=vec4(mix(center,smoothColor,weight),1);\n}\n", "copy": "#version 300 es\nprecision highp float;\nprecision highp sampler2D;\nuniform sampler2D source;\nuniform vec2 outputSize;\nout vec4 fragColor;\n// Outputs the source resampled bilinearly to outputSize.\nvoid main(){fragColor=vec4(texture(source,gl_FragCoord.xy/outputSize).rgb,1);}\n", "cut": "#version 300 es\nprecision highp float;\nprecision highp sampler2D;\nuniform sampler2D source, previous;\nout vec4 fragColor;\n// Outputs in R the mean luma difference of a 16x16 sample grid between source and previous (scene cut).\nvoid main(){float difference=0.;for(int y=0;y<16;y++)for(int x=0;x<16;x++){\n vec2 uv=(vec2(x,y)+.5)/16.;vec3 d=abs(texture(source,uv).rgb-texture(previous,uv).rgb);\n difference+=dot(d,vec3(.2126,.7152,.0722))/256.;\n}fragColor=vec4(difference,0,0,1);}\n", "downsample": "#version 300 es\nprecision highp float;\nprecision highp sampler2D;\n// Quarter-size copy for the motion search (audit C07): each output pixel averages the 4x4 source area\n// around the point copy.glsl would sample, with four bilinear taps one source pixel off that point (each\n// one between four source pixels). One bilinear tap per pixel (copy.glsl) reads only 2x2 of the 16 pixels\n// and lets fine periodic detail alias. Same uv mapping as copy.glsl, so odd sizes stay aligned.\nuniform sampler2D source;\nuniform vec2 outputSize;\nout vec4 fragColor;\n// Outputs the 4-tap box average of the source at outputSize (quarter-size input of the motion search).\nvoid main(){\n vec2 size=vec2(textureSize(source,0)),center=gl_FragCoord.xy/outputSize*size;\n vec3 sum=vec3(0);\n for(int i=0;i<4;i++){vec2 o=vec2(i==0||i==2?-1.:1.,i<2?-1.:1.);sum+=texture(source,(center+o)/size).rgb;}\n fragColor=vec4(sum*.25,1);\n}\n", "easu": "#version 300 es\nprecision highp float;\nprecision highp sampler2D;\nuniform sampler2D source;uniform vec2 outputSize;out vec4 fragColor;\n// 1/x with x floored at 1e-8, so a zero denominator never yields inf.\nfloat safeRcp(float x){return 1./max(x,1e-8);}float safeRsq(float x){return inversesqrt(max(x,1e-8));}\n// Clamps x to [0,1] (HLSL saturate, used by the FSR port).\nfloat saturate(float x){return clamp(x,0.,1.);}vec3 min3(vec3 a,vec3 b,vec3 c){return min(a,min(b,c));}vec3 max3(vec3 a,vec3 b,vec3 c){return max(a,max(b,c));}\n// WebGL2 has no textureGather. Fetch each texel once (RGB) and split channels in gather order.\nvoid gatherRGB(vec2 uv,out vec4 r,out vec4 g,out vec4 b){ivec2 size=textureSize(source,0);ivec2 p=ivec2(floor(uv*vec2(size)-.5));\n vec3 t0=texelFetch(source,clamp(p+ivec2(0,1),ivec2(0),size-1),0).rgb,t1=texelFetch(source,clamp(p+ivec2(1,1),ivec2(0),size-1),0).rgb;\n vec3 t2=texelFetch(source,clamp(p+ivec2(1,0),ivec2(0),size-1),0).rgb,t3=texelFetch(source,clamp(p,ivec2(0),size-1),0).rgb;\n r=vec4(t0.r,t1.r,t2.r,t3.r);g=vec4(t0.g,t1.g,t2.g,t3.g);b=vec4(t0.b,t1.b,t2.b,t3.b);}\n\n// FidelityFX Super Resolution Sample\n//\n// Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.\n// Permission is hereby granted, free of charge, to any person obtaining a copy\n// of this software and associated documentation files(the \"Software\"), to deal\n// in the Software without restriction, including without limitation the rights\n// to use, copy, modify, merge, publish, distribute, sublicense, and / or sell\n// copies of the Software, and to permit persons to whom the Software is\n// furnished to do so, subject to the following conditions :\n// The above copyright notice and this permission notice shall be included in\n// all copies or substantial portions of the Software.\n// THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\n// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\n// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.IN NO EVENT SHALL THE\n// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\n// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\n// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN\n// THE SOFTWARE.\n void FsrEasuTapF(\n inout vec3 aC, // Accumulated color, with negative lobe.\n inout float aW, // Accumulated weight.\n vec2 off, // Pixel offset from resolve position to tap.\n vec2 dir, // Gradient direction.\n vec2 len, // Length.\n float lob, // Negative lobe strength.\n float clp, // Clipping point.\n vec3 c){ // Tap color.\n  // Rotate offset by direction.\n  vec2 v;\n  v.x=(off.x*( dir.x))+(off.y*dir.y);\n  v.y=(off.x*(-dir.y))+(off.y*dir.x);\n  // Anisotropy.\n  v*=len;\n  // Compute distance^2.\n  float d2=v.x*v.x+v.y*v.y;\n  // Limit to the window as at corner, 2 taps can easily be outside.\n  d2=min(d2,clp);\n  // Approximation of lancos2 without sin() or rcp(), or sqrt() to get x.\n  //  (25/16 * (2/5 * x^2 - 1)^2 - (25/16 - 1)) * (1/4 * x^2 - 1)^2\n  //  |_______________________________________|   |_______________|\n  //                   base                             window\n  // The general form of the 'base' is,\n  //  (a*(b*x^2-1)^2-(a-1))\n  // Where 'a=1/(2*b-b^2)' and 'b' moves around the negative lobe.\n  float wB=float(2.0/5.0)*d2+float(-1.0);\n  float wA=lob*d2+float(-1.0);\n  wB*=wB;\n  wA*=wA;\n  wB=float(25.0/16.0)*wB+float(-(25.0/16.0-1.0));\n  float w=wB*wA;\n  // Do weighted average.\n  aC+=c*w;aW+=w;}\n//------------------------------------------------------------------------------------------------------------------------------\n // Accumulate direction and length.\n void FsrEasuSetF(\n inout vec2 dir,\n inout float len,\n vec2 pp,\n bool biS,bool biT,bool biU,bool biV,\n float lA,float lB,float lC,float lD,float lE){\n  // Compute bilinear weight, branches factor out as predicates are compiler time immediates.\n  //  s t\n  //  u v\n  float w = float(0.0);\n  if(biS)w=(float(1.0)-pp.x)*(float(1.0)-pp.y);\n  if(biT)w=           pp.x *(float(1.0)-pp.y);\n  if(biU)w=(float(1.0)-pp.x)*           pp.y ;\n  if(biV)w=           pp.x *           pp.y ;\n  // Direction is the '+' diff.\n  //    a\n  //  b c d\n  //    e\n  // Then takes magnitude from abs average of both sides of 'c'.\n  // Length converts gradient reversal to 0, smoothly to non-reversal at 1, shaped, then adding horz and vert terms.\n  float dc=lD-lC;\n  float cb=lC-lB;\n  float lenX=max(abs(dc),abs(cb));\n  lenX=safeRcp(lenX);\n  float dirX=lD-lB;\n  dir.x+=dirX*w;\n  lenX=saturate(abs(dirX)*lenX);\n  lenX*=lenX;\n  len+=lenX*w;\n  // Repeat for the y axis.\n  float ec=lE-lC;\n  float ca=lC-lA;\n  float lenY=max(abs(ec),abs(ca));\n  lenY=safeRcp(lenY);\n  float dirY=lE-lA;\n  dir.y+=dirY*w;\n  lenY=saturate(abs(dirY)*lenY);\n  lenY*=lenY;\n  len+=lenY*w;}\n//------------------------------------------------------------------------------------------------------------------------------\n // FSR 1 EASU: writes into pix the 12-tap edge-adaptive upscaled color of output pixel ip, deringed.\n void FsrEasuF(\n out vec3 pix,\n vec2 ip, // Integer pixel position in output.\n vec4 con0, // Constants generated by FsrEasuCon().\n vec4 con1,\n vec4 con2,\n vec4 con3){\n//------------------------------------------------------------------------------------------------------------------------------\n  // Get position of 'f'.\n  vec2 pp=vec2(ip)*vec2(con0.xy)+vec2(con0.zw);\n  vec2 fp=floor(pp);\n  pp-=fp;\n//------------------------------------------------------------------------------------------------------------------------------\n  // 12-tap kernel.\n  //    b c\n  //  e f g h\n  //  i j k l\n  //    n o\n  // Gather 4 ordering.\n  //  a b\n  //  r g\n  // For packed FP16, need either {rg} or {ab} so using the following setup for gather in all versions,\n  //    a b    <- unused (z)\n  //    r g\n  //  a b a b\n  //  r g r g\n  //    a b\n  //    r g    <- unused (z)\n  // Allowing dead-code removal to remove the 'z's.\n  vec2 p0=fp*vec2(con1.xy)+vec2(con1.zw);\n  // These are from p0 to avoid pulling two constants on pre-Navi hardware.\n  vec2 p1=p0+vec2(con2.xy);\n  vec2 p2=p0+vec2(con2.zw);\n  vec2 p3=p0+vec2(con3.xy);\n  vec4 bczzR,bczzG,bczzB,ijfeR,ijfeG,ijfeB,klhgR,klhgG,klhgB,zzonR,zzonG,zzonB;\n  gatherRGB(p0,bczzR,bczzG,bczzB);\n  gatherRGB(p1,ijfeR,ijfeG,ijfeB);\n  gatherRGB(p2,klhgR,klhgG,klhgB);\n  gatherRGB(p3,zzonR,zzonG,zzonB);\n//------------------------------------------------------------------------------------------------------------------------------\n  // Simplest multi-channel approximate luma possible (luma times 2, in 2 FMA/MAD).\n  vec4 bczzL=bczzB*vec4(0.5)+(bczzR*vec4(0.5)+bczzG);\n  vec4 ijfeL=ijfeB*vec4(0.5)+(ijfeR*vec4(0.5)+ijfeG);\n  vec4 klhgL=klhgB*vec4(0.5)+(klhgR*vec4(0.5)+klhgG);\n  vec4 zzonL=zzonB*vec4(0.5)+(zzonR*vec4(0.5)+zzonG);\n  // Rename.\n  float bL=bczzL.x;\n  float cL=bczzL.y;\n  float iL=ijfeL.x;\n  float jL=ijfeL.y;\n  float fL=ijfeL.z;\n  float eL=ijfeL.w;\n  float kL=klhgL.x;\n  float lL=klhgL.y;\n  float hL=klhgL.z;\n  float gL=klhgL.w;\n  float oL=zzonL.z;\n  float nL=zzonL.w;\n  // Accumulate for bilinear interpolation.\n  vec2 dir=vec2(0.0);\n  float len=float(0.0);\n  FsrEasuSetF(dir,len,pp,true, false,false,false,bL,eL,fL,gL,jL);\n  FsrEasuSetF(dir,len,pp,false,true ,false,false,cL,fL,gL,hL,kL);\n  FsrEasuSetF(dir,len,pp,false,false,true ,false,fL,iL,jL,kL,nL);\n  FsrEasuSetF(dir,len,pp,false,false,false,true ,gL,jL,kL,lL,oL);\n//------------------------------------------------------------------------------------------------------------------------------\n  // Normalize with approximation, and cleanup close to zero.\n  vec2 dir2=dir*dir;\n  float dirR=dir2.x+dir2.y;\n  bool zro=dirR<float(1.0/32768.0);\n  dirR=safeRsq(dirR);\n  dirR=zro?float(1.0):dirR;\n  dir.x=zro?float(1.0):dir.x;\n  dir*=vec2(dirR);\n  // Transform from {0 to 2} to {0 to 1} range, and shape with square.\n  len=len*float(0.5);\n  len*=len;\n  // Stretch kernel {1.0 vert|horz, to sqrt(2.0) on diagonal}.\n  float stretch=(dir.x*dir.x+dir.y*dir.y)*safeRcp(max(abs(dir.x),abs(dir.y)));\n  // Anisotropic length after rotation,\n  //  x := 1.0 lerp to 'stretch' on edges\n  //  y := 1.0 lerp to 2x on edges\n  vec2 len2=vec2(float(1.0)+(stretch-float(1.0))*len,float(1.0)+float(-0.5)*len);\n  // Based on the amount of 'edge',\n  // the window shifts from +/-{sqrt(2.0) to slightly beyond 2.0}.\n  float lob=float(0.5)+float((1.0/4.0-0.04)-0.5)*len;\n  // Set distance^2 clipping point to the end of the adjustable window.\n  float clp=safeRcp(lob);\n//------------------------------------------------------------------------------------------------------------------------------\n  // Accumulation mixed with min/max of 4 nearest.\n  //    b c\n  //  e f g h\n  //  i j k l\n  //    n o\n  vec3 min4=min(min3(vec3(ijfeR.z,ijfeG.z,ijfeB.z),vec3(klhgR.w,klhgG.w,klhgB.w),vec3(ijfeR.y,ijfeG.y,ijfeB.y)),\n               vec3(klhgR.x,klhgG.x,klhgB.x));\n  vec3 max4=max(max3(vec3(ijfeR.z,ijfeG.z,ijfeB.z),vec3(klhgR.w,klhgG.w,klhgB.w),vec3(ijfeR.y,ijfeG.y,ijfeB.y)),\n               vec3(klhgR.x,klhgG.x,klhgB.x));\n  // Accumulation.\n  vec3 aC=vec3(0.0);\n  float aW=float(0.0);\n  FsrEasuTapF(aC,aW,vec2( 0.0,-1.0)-pp,dir,len2,lob,clp,vec3(bczzR.x,bczzG.x,bczzB.x)); // b\n  FsrEasuTapF(aC,aW,vec2( 1.0,-1.0)-pp,dir,len2,lob,clp,vec3(bczzR.y,bczzG.y,bczzB.y)); // c\n  FsrEasuTapF(aC,aW,vec2(-1.0, 1.0)-pp,dir,len2,lob,clp,vec3(ijfeR.x,ijfeG.x,ijfeB.x)); // i\n  FsrEasuTapF(aC,aW,vec2( 0.0, 1.0)-pp,dir,len2,lob,clp,vec3(ijfeR.y,ijfeG.y,ijfeB.y)); // j\n  FsrEasuTapF(aC,aW,vec2( 0.0, 0.0)-pp,dir,len2,lob,clp,vec3(ijfeR.z,ijfeG.z,ijfeB.z)); // f\n  FsrEasuTapF(aC,aW,vec2(-1.0, 0.0)-pp,dir,len2,lob,clp,vec3(ijfeR.w,ijfeG.w,ijfeB.w)); // e\n  FsrEasuTapF(aC,aW,vec2( 1.0, 1.0)-pp,dir,len2,lob,clp,vec3(klhgR.x,klhgG.x,klhgB.x)); // k\n  FsrEasuTapF(aC,aW,vec2( 2.0, 1.0)-pp,dir,len2,lob,clp,vec3(klhgR.y,klhgG.y,klhgB.y)); // l\n  FsrEasuTapF(aC,aW,vec2( 2.0, 0.0)-pp,dir,len2,lob,clp,vec3(klhgR.z,klhgG.z,klhgB.z)); // h\n  FsrEasuTapF(aC,aW,vec2( 1.0, 0.0)-pp,dir,len2,lob,clp,vec3(klhgR.w,klhgG.w,klhgB.w)); // g\n  FsrEasuTapF(aC,aW,vec2( 1.0, 2.0)-pp,dir,len2,lob,clp,vec3(zzonR.z,zzonG.z,zzonB.z)); // o\n  FsrEasuTapF(aC,aW,vec2( 0.0, 2.0)-pp,dir,len2,lob,clp,vec3(zzonR.w,zzonG.w,zzonB.w)); // n\n//------------------------------------------------------------------------------------------------------------------------------\n  // Normalize and dering.\n  pix=min(max4,max(min4,aC*vec3(safeRcp(aW))));}\n// Outputs the EASU-upscaled source color at outputSize (FSR constants derived from the two sizes).\nvoid main(){vec2 size=vec2(textureSize(source,0)),scale=size/outputSize;\n vec4 con0=vec4(scale,.5*scale-.5),con1=vec4(1./size,vec2(1,-1)/size),con2=vec4(vec2(-1,2)/size,vec2(1,2)/size),con3=vec4(vec2(0,4)/size,0,0);\n vec3 c;FsrEasuF(c,gl_FragCoord.xy-.5,con0,con1,con2,con3);fragColor=vec4(c,1);}\n", "finish": "#version 300 es\nprecision highp float;\nprecision highp sampler2D;\nuniform sampler2D source;\nuniform vec2 outputSize;\nuniform float contrast,saturation,shadows,deband;\nuniform bool diagnostic;\nout vec4 fragColor;\n// Also embedded in the sharpening shader: round only at final presentation.\nvec3 finishColor(vec3 c){\n float l=dot(c,vec3(.2126,.7152,.0722));\n c+=shadows*pow(max(0.,1.-l),3.)*.15;\n float noise=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;\n // Full half-LSB dither preserves fractional levels; scaling it by filter strength\n // would bias rounding. Integer black/white remain unchanged after quantization.\n if(deband>0.)c+=noise/255.;\n if(diagnostic)c=mix(c,vec3(1,0,.75),.65);\n return clamp(c,0.,1.);\n}\n// Outputs the source with saturation and contrast, then finishColor (shadows, dither, diagnostic tint).\nvoid main(){vec3 c=texture(source,gl_FragCoord.xy/outputSize).rgb;\n float l=dot(c,vec3(.2126,.7152,.0722));\n c=mix(vec3(l),c,saturation);c=(c-.5)*contrast+.5;\n fragColor=vec4(finishColor(c),1.);}\n", "motion": "#version 300 es\nprecision highp float;\nprecision highp sampler2D;\n// source/previous: quarter-size raw frames; fullSource/fullPrevious: the raw frame and the previous raw frame\n// (audit C06: the same signal in both searches; the processed history is only blended by temporal.glsl).\nuniform sampler2D source, previous, cut, fullSource, fullPrevious;\nuniform vec2 outputSize;\nuniform bool validHistory;\nout vec4 fragColor;\n// Rec.709 luma of c.\nfloat lum(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}\nfloat lowLuma[5],fullLuma[5];\n// Mean abs luma error of the 5-tap cross at candidate (quarter-size frames); tiny bias favors short vectors.\nfloat matchingError(vec2 uv,vec2 candidate,vec2 stepSize){\n float error=0.;for(int i=0;i<5;i++){\n  vec2 d=i==0?vec2(0):i==1?vec2(1,0):i==2?vec2(-1,0):i==3?vec2(0,1):vec2(0,-1);\n  error+=abs(lowLuma[i]-lum(texture(previous,uv+(d+candidate)*stepSize).rgb))*.2;\n }return error+length(candidate)*.00001;\n}\n// Mean abs luma error of the wide 5-tap cross (3 px arms) at offset, in full-size pixels.\nfloat fineError(vec2 uv,vec2 offset){\n vec2 size=vec2(textureSize(fullSource,0));\n float error=0.;\n for(int i=0;i<5;i++){\n  vec2 d=i==0?vec2(0):i==1?vec2(3,0):i==2?vec2(-3,0):i==3?vec2(0,3):vec2(0,-3);\n  error+=abs(fullLuma[i]-lum(texture(fullPrevious,uv+(d+offset)/size).rgb))*.2;\n }\n return error;\n}\n// Outputs the motion field: xy = vector in half source pixels (128 = zero), z = confidence; zero after a cut.\nvoid main(){\n if(!validHistory||texture(cut,vec2(.5)).r>.12){fragColor=vec4(vec2(128./255.),0,1);return;}\n vec2 uv=gl_FragCoord.xy/outputSize,stepSize=1./vec2(textureSize(source,0));\n // Current-frame samples do not depend on the candidate vector. Fetch once.\n for(int i=0;i<5;i++){\n  vec2 d=i==0?vec2(0):i==1?vec2(1,0):i==2?vec2(-1,0):i==3?vec2(0,1):vec2(0,-1);\n  lowLuma[i]=lum(texture(source,uv+d*stepSize).rgb);\n  fullLuma[i]=lum(texture(fullSource,uv+d*3./vec2(textureSize(fullSource,0))).rgb);\n }\n float best=10.,second=10.;vec2 offset=vec2(0);\n // Keep the fine local search, then search coarse offsets up to 32 source pixels.\n for(int pass=0;pass<2;pass++)for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++){\n  if(pass==1&&x==0&&y==0)continue;\n  vec2 candidate=vec2(x,y)*(pass==0?1.:4.);float error=matchingError(uv,candidate,stepSize);\n  if(error<best){second=best;best=error;offset=candidate;}else second=min(second,error);\n }\n vec2 coarse=offset;\n // Refine only a winning coarse vector. Maximum supported displacement is 40px.\n if(any(greaterThan(abs(coarse),vec2(2))))for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++){\n  vec2 candidate=coarse+vec2(x,y);\n  if(all(lessThanEqual(abs(candidate),vec2(2)))||all(lessThan(abs(mod(candidate,4.)),vec2(.001))))continue;\n  float error=matchingError(uv,candidate,stepSize);\n  if(error<best){second=best;best=error;offset=candidate;}else second=min(second,error);\n }\n float coarseConfidence=smoothstep(.0002,.004,second-best);\n // Refine only at the small motion-field resolution. No extra full-frame pass.\n // Use the actual size ratio: odd source dimensions are not exactly 4:1.\n vec2 fullSize=vec2(textureSize(fullSource,0));\n vec2 center=offset*fullSize/vec2(textureSize(source,0)),fine=center;\n float fineBest=10.,fineSecond=10.;\n for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++){\n  vec2 candidate=center+vec2(x,y);float error=fineError(uv,candidate);\n  if(error<fineBest){fineSecond=fineBest;fineBest=error;fine=candidate;}else fineSecond=min(fineSecond,error);\n }\n float confidence=(1.-smoothstep(.008,.045,fineBest))*max(coarseConfidence,smoothstep(.0002,.004,fineSecond-fineBest));\n center=fine;\n for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){\n  if(x==0&&y==0)continue;\n  vec2 candidate=center+vec2(x,y)*.5;float error=fineError(uv,candidate);\n  if(error<fineBest){fineBest=error;fine=candidate;}\n }\n // Exact half-pixel encoding in RGBA8, including zero (128), without float targets.\n fragColor=vec4((clamp(round(fine*2.),vec2(-128),vec2(127))+128.)/255.,confidence,1.);\n}\n", "rcas": "#version 300 es\nprecision highp float;\nprecision highp sampler2D;\n// FidelityFX Super Resolution Sample\n//\n// Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.\n// Permission is hereby granted, free of charge, to any person obtaining a copy\n// of this software and associated documentation files(the \"Software\"), to deal\n// in the Software without restriction, including without limitation the rights\n// to use, copy, modify, merge, publish, distribute, sublicense, and / or sell\n// copies of the Software, and to permit persons to whom the Software is\n// furnished to do so, subject to the following conditions :\n// The above copyright notice and this permission notice shall be included in\n// all copies or substantial portions of the Software.\n// THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\n// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\n// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.IN NO EVENT SHALL THE\n// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\n// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\n// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN\n// THE SOFTWARE.\n\n// RCAS port of vendor/ffx_fsr1.h FsrRcasF, denoise enabled.\n// Exact guarded reciprocals replace AMD approximations. Local halo limiter is ours.\nuniform sampler2D data;\nuniform vec2 outputSize;\nuniform float rcasStrength,haloMargin,noiseFloor,contrast,saturation,shadows,deband;\nuniform bool diagnostic,lumaSharpen;\nout vec4 fragColor;\nvec3 finishColor(vec3 c){\n float l=dot(c,vec3(.2126,.7152,.0722));\n c+=shadows*pow(max(0.,1.-l),3.)*.15;\n float noise=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;\n // Full half-LSB dither preserves fractional levels; scaling it by filter strength\n // would bias rounding. Integer black/white remain unchanged after quantization.\n if(deband>0.)c+=noise/255.;\n if(diagnostic)c=mix(c,vec3(1,0,.75),.65);\n return clamp(c,0.,1.);\n}\n// Outputs the source with saturation and contrast, then finishColor (shadows, dither, diagnostic tint).\n\nfloat luma2(vec3 c){return c.b*.5+c.r*.5+c.g;}\n// Outputs RCAS-sharpened color (denoised, halo-limited), then saturation, contrast and finishColor.\nvoid main(){\n vec2 uv=gl_FragCoord.xy/outputSize,stepSize=1./vec2(textureSize(data,0));\n vec3 e=texture(data,uv).rgb,c=e;\n if(rcasStrength>0.){\n  vec3 b=texture(data,uv+vec2(0,-1)*stepSize).rgb,d=texture(data,uv+vec2(-1,0)*stepSize).rgb;\n  vec3 f=texture(data,uv+vec2(1,0)*stepSize).rgb,h=texture(data,uv+vec2(0,1)*stepSize).rgb;\n  float bl=luma2(b),dl=luma2(d),el=luma2(e),fl=luma2(f),hl=luma2(h);\n  float range=max(max(max(bl,dl),max(fl,hl)),el)-min(min(min(bl,dl),min(fl,hl)),el);\n  float noise=1.-.5*clamp(abs(.25*(bl+dl+fl+hl)-el)/max(range,1e-6),0.,1.);\n  vec3 mn=min(min(b,d),min(f,h)),mx=max(max(b,d),max(f,h));\n  vec3 hitMin=min(mn,e)/max(4.*mx,vec3(1e-6));\n  vec3 hitMax=(1.-max(mx,e))/min(4.*mn-4.,vec3(-1e-6));\n  vec3 lobes=max(-hitMin,hitMax);\n  float lobe=max(-.1875,min(max(max(lobes.r,lobes.g),lobes.b),0.))*rcasStrength*noise;\n  c=(lobe*(b+d+f+h)+e)/(4.*lobe+1.);\n  vec3 lo=min(mn,e),hi=max(mx,e);\n  float detail=smoothstep(noiseFloor,noiseFloor+4./255.,max(max(hi.r-lo.r,hi.g-lo.g),hi.b-lo.b));\n  c=clamp(mix(e,c,detail),lo-haloMargin,hi+haloMargin);\n  if(lumaSharpen)c=clamp(e+vec3(dot(c-e,vec3(.2126,.7152,.0722))),0.,1.);\n }\n float l=dot(c,vec3(.299,.587,.114));c=mix(vec3(l),c,saturation);c=contrast*(c-.5)+.5;\n fragColor=vec4(finishColor(c),1);\n}\n", "sgsr": "#version 300 es\n// Snapdragon Game Super Resolution 1 (SGSR 1), adapted from\n// https://github.com/SnapdragonStudios/snapdragon-gsr sgsr/v1/include/glsl/sgsr1_shader_mobile.frag\n//\n// Copyright (c) 2025, Qualcomm Innovation Center, Inc. All rights reserved.\n// (LICENSE file of the repository: Copyright (c) 2023, Qualcomm Innovation Center, Inc. All rights reserved.)\n// SPDX-License-Identifier: BSD-3-Clause\n//\n// Redistribution and use in source and binary forms, with or without\n// modification, are permitted provided that the following conditions are met:\n//\n// 1. Redistributions of source code must retain the above copyright notice,\n//    this list of conditions and the following disclaimer.\n//\n// 2. Redistributions in binary form must reproduce the above copyright notice,\n//    this list of conditions and the following disclaimer in the documentation\n//    and/or other materials provided with the distribution.\n//\n// 3. Neither the name of the copyright holder nor the names of its contributors\n//    may be used to endorse or promote products derived from this software\n//    without specific prior written permission.\n//\n// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS \"AS IS\"\n// AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE\n// IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE\n// ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE\n// LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR\n// CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF\n// SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS\n// INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN\n// CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)\n// ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE\n// POSSIBILITY OF SUCH DAMAGE.\n//\n// Changes here (docs/historico/spec2-estudo.md, Spec 3 item 5): WebGL2 has no textureGather, so the 12 luma\n// samples are texelFetch reads of Rec.709 luma (upstream gathers the green channel); edge threshold\n// and sharpness are uniforms (measured 20/255 and 1.0 for compressed video: the original 8/255 and 2.0\n// enhance codec artifacts); a zero-sum guard; and the output finishing of the sharpening pass it\n// replaces (saturation, contrast, shadows, dither, diagnostic tint), appended by tools/build.py.\n// SGSR_PRECISION is mediump on half-precision GPUs (set by the engine), highp elsewhere.\n#ifndef SGSR_PRECISION\n#define SGSR_PRECISION highp\n#endif\nprecision SGSR_PRECISION float;\nprecision highp int;\nprecision SGSR_PRECISION sampler2D;\nuniform sampler2D source;uniform highp vec2 outputSize;uniform float sharp,threshold;\nuniform float brightness,contrast,saturation,shadows,deband;uniform bool diagnostic;\nout vec4 fragColor;\nvec3 finishColor(vec3 c){\n float l=dot(c,vec3(.2126,.7152,.0722));\n c+=shadows*pow(max(0.,1.-l),3.)*.15;\n float noise=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;\n // Full half-LSB dither preserves fractional levels; scaling it by filter strength\n // would bias rounding. Integer black/white remain unchanged after quantization.\n if(deband>0.)c+=noise/255.;\n if(diagnostic)c=mix(c,vec3(1,0,.75),.65);\n return clamp(c,0.,1.);\n}\n// Outputs the source with saturation and contrast, then finishColor (shadows, dither, diagnostic tint).\n\nfloat L(ivec2 p,ivec2 m){return dot(texelFetch(source,clamp(p,ivec2(0),m),0).rgb,vec3(.2126,.7152,.0722));}\n// Polynomial Lanczos-2 approximation for a squared distance x (SGSR fastLanczos2).\nfloat fastLanczos2(float x){float wA=x-4.;float wB=x*wA-wA;wA*=wA;return wB*wA;}\n// Lanczos weight of one luma tap at (dx,dy), reduced by its deviation; returns (weight, weight*luma).\nvec2 weightY(float dx,float dy,float c,float std){float x=(dx*dx+dy*dy)*.55+clamp(abs(c)*std,0.,1.);float w=fastLanczos2(x);return vec2(w,w*c);}\n// Outputs SGSR 1 upscaled color: luma edge sharpening when the vote passes threshold, then the finishing.\nvoid main(){\n highp vec2 size=vec2(textureSize(source,0)),uv=gl_FragCoord.xy/outputSize;ivec2 m=ivec2(size)-1;\n vec3 color=textureLod(source,uv,0.).rgb;float cy=dot(color,vec3(.2126,.7152,.0722));\n highp vec2 img=uv*size+vec2(-.5,.5),ip=floor(img);vec2 pl=vec2(img-ip);ivec2 P=ivec2(ip);\n vec4 left;left.y=L(P,m);left.z=L(P+ivec2(0,-1),m);\n float vote=abs(left.z-left.y)+abs(cy-left.y)+abs(cy-left.z);\n if(vote>threshold){\n  left.x=L(P+ivec2(-1,0),m);left.w=L(P+ivec2(-1,-1),m);\n  vec4 right=vec4(L(P+ivec2(1,0),m),L(P+ivec2(2,0),m),L(P+ivec2(2,-1),m),L(P+ivec2(1,-1),m));\n  vec4 ud=vec4(L(P+ivec2(0,-2),m),L(P+ivec2(1,-2),m),L(P+ivec2(1,1),m),L(P+ivec2(0,1),m));\n  float mean=(left.y+left.z+right.x+right.w)*.25;left-=mean;right-=mean;ud-=mean;float cw=cy-mean;\n  vec4 a=abs(left)+abs(right)+abs(ud);float std=2.181818/max(a.x+a.y+a.z+a.w,1e-4);\n  vec2 s=weightY(pl.x,pl.y+1.,ud.x,std)+weightY(pl.x-1.,pl.y+1.,ud.y,std)+weightY(pl.x-1.,pl.y-2.,ud.z,std)+weightY(pl.x,pl.y-2.,ud.w,std);\n  s+=weightY(pl.x+1.,pl.y-1.,left.x,std)+weightY(pl.x,pl.y-1.,left.y,std)+weightY(pl.x,pl.y,left.z,std)+weightY(pl.x+1.,pl.y,left.w,std);\n  s+=weightY(pl.x-1.,pl.y-1.,right.x,std)+weightY(pl.x-2.,pl.y-1.,right.y,std)+weightY(pl.x-2.,pl.y,right.z,std)+weightY(pl.x-1.,pl.y,right.w,std);\n  float fy=s.y/(abs(s.x)>1e-5?s.x:1e-5),mx=max(max(left.y,left.z),max(right.x,right.w)),mn=min(min(left.y,left.z),min(right.x,right.w));\n  fy=clamp(sharp*fy,mn,mx);float dy=clamp(fy-cw,-23./255.,23./255.);color=clamp(color+dy,0.,1.);\n }\n // Same order as the sharpening pass it replaces (casFiltered): saturation, contrast, brightness, finish.\n color=mix(vec3(dot(color,vec3(.299,.587,.114))),color,saturation);color=contrast*(color-.5)+.5;color=brightness*color;\n fragColor=vec4(finishColor(color),1);\n}\n", "spatial": "#version 300 es\n// Compiled variants (restoration-engine.js, spatialSource) define SPATIAL_FIXED, the SPATIAL_* switches\n// below and SPATIAL_PRECISION after the #version line: disabled filters are compiled out and the loop\n// and flags become constants. Without them this is the generic shader driven by uniforms only.\n#ifndef SPATIAL_PRECISION\n#define SPATIAL_PRECISION highp\n#endif\n#ifndef SPATIAL_CLEANUP\n#define SPATIAL_CLEANUP 1\n#endif\n#ifndef SPATIAL_DEBAND\n#define SPATIAL_DEBAND 1\n#endif\n#ifndef SPATIAL_CHROMA\n#define SPATIAL_CHROMA 1\n#endif\n#ifndef SPATIAL_DETAIL\n#define SPATIAL_DETAIL 1\n#endif\n#ifndef SPATIAL_ANTIALIAS\n#define SPATIAL_ANTIALIAS 1\n#endif\n// Color math may run in mediump (half floats on Adreno/Mali); pixel coordinates stay highp.\nprecision SPATIAL_PRECISION float;\nprecision highp sampler2D;\nuniform sampler2D source;\nuniform float cleanup, deband, chroma, detail, antialias;\n#ifdef SPATIAL_FIXED\nconst float debandTaps=SPATIAL_TAPS;\nconst bool quantize=SPATIAL_QUANTIZE,selective=SPATIAL_SELECTIVE;\n#else\nuniform float debandTaps;\nuniform bool quantize,selective;\n#endif\nout vec4 fragColor;\n// Largest absolute channel of c: the step measure of the selective (per-channel) mode.\nfloat peak(vec3 c){return max(max(abs(c.r),abs(c.g)),abs(c.b));}\n// Rec.709 luma of c.\nfloat lum(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}\n// texelFetch of source at pixel p, clamped to the texture edge.\nvec3 at(highp vec2 p){return texelFetch(source,clamp(ivec2(p),ivec2(0),textureSize(source,0)-1),0).rgb;}\n// Outputs the source after the spatial filters (cleanup, deband, chroma, detail, antialias), same size.\nvoid main(){\n highp vec2 p=gl_FragCoord.xy-.5;vec3 c=at(p), result=c;\n vec3 west=at(p-vec2(1,0)),east=at(p+vec2(1,0));\n vec3 south=at(p-vec2(0,1)),north=at(p+vec2(0,1));\n // Gradient sign reversals identify fine texture/extrema, even at low contrast.\n // Reuse these neighbors for cleanup; no extra classification render target.\n float reversal=sqrt(max(0.,max(-lum(c-west)*lum(east-c),-lum(c-south)*lum(north-c))));\n float textureMask=smoothstep(.003,.015,reversal);\n // Color extrema matter even on nearly isoluminant colored text and fine lines.\n if(selective){\n  vec3 rx=max(-(c-west)*(east-c),-(c-south)*(north-c));\n  textureMask=max(textureMask,smoothstep(.003,.015,sqrt(max(0.,max(max(rx.r,rx.g),rx.b)))));\n }\n // Detect a small step between smooth regions; do not assume a codec block grid.\n #if SPATIAL_CLEANUP\n if(cleanup>0.)for(int axis=0;axis<2;axis++){\n  vec2 d=axis==0?vec2(1,0):vec2(0,1);\n  vec3 l=axis==0?west:south,ll=at(p-2.*d),r=axis==0?east:north,rr=at(p+2.*d);\n  float left=selective?peak(c-l):abs(lum(c-l)),right=selective?peak(r-c):abs(lum(r-c));\n  float outerL=selective?peak(l-ll):abs(lum(l-ll)),outerR=selective?peak(rr-r):abs(lum(rr-r));\n  float jump=max(left,right),side=min(left,right);\n  float smoothSides=1.-smoothstep(.003,.025,max(max(outerL,outerR),side));\n  float smallStep=smoothstep(.003,.012,jump)*(1.-smoothstep(.04,.10,jump));\n  // Reject a continuous ramp: it is not evidence of a compression boundary.\n  float confidence=selective?1.-smoothstep(.2,.7,max(max(outerL,outerR),side)/max(jump,1e-5)):1.;\n  vec3 across=left>right?l:r;\n  result=mix(result,(c+across)*.5,cleanup*confidence*smoothSides*smallStep*.8*(1.-textureMask));\n }\n #endif\n #if SPATIAL_DEBAND\n if(deband>0.){\n  vec3 avg=vec3(0);float diff=0.,weightSum=0.;\n  float radius=mix(2.,8.,deband);\n  for(int i=0;i<4;i++){\n   if(float(i)>=debandTaps)break;\n   vec2 d=i==0?vec2(1,.5):i==1?vec2(-1,-.5):i==2?vec2(.5,-1):vec2(-.5,1);\n   // trunc, not floor: opposite taps stay exactly opposite (audit C12; floor(-a) != -floor(a) shifted the\n   // mean by half a pixel toward -x,-y).\n   vec3 n=at(p+trunc(d*radius));\n   // Outlying samples across an edge cannot pull a smooth region toward it.\n   float weight=selective?1.-smoothstep(.006,.012+deband*.04,peak(n-c)):1.;\n   avg+=n*weight;weightSum+=weight;\n   diff=max(diff,max(max(abs(n.r-c.r),abs(n.g-c.g)),abs(n.b-c.b)));\n  }\n  avg=weightSum>0.?avg/weightSum:c;\n  float flatRegion=1.-smoothstep(.006,.012+deband*.04,diff);\n  result=mix(result,avg,deband*flatRegion*.8*(1.-textureMask));\n }\n #endif\n #if SPATIAL_CHROMA\n if(chroma>0.){\n  // Chroma from luma. 4:2:0 color is upsampled with a ~2 px blur while luma\n  // stays sharp. Across a luma edge, samples 2 px away on each side carry\n  // clean color; the center luma says which side (or blend) it belongs to.\n  vec2 g=vec2(lum(east)-lum(west),lum(north)-lum(south));\n  float gl=length(g);\n  if(gl>4./255.){\n   highp vec2 size=vec2(textureSize(source,0)),uv=(p+.5)/size,d=g/gl*2./size;\n   vec3 A=texture(source,uv-d).rgb,B=texture(source,uv+d).rgb;\n   float yA=lum(A),yB=lum(B),Y=lum(result),span=yB-yA;\n   float s=clamp((Y-yA)/(abs(span)>1e-4?span:1e-4),0.,1.);\n   vec2 cA=vec2(A.b,A.r)-yA,cB=vec2(B.b,B.r)-yB,cur=vec2(result.b,result.r)-Y,pred=mix(cA,cB,s);\n   // Only a blend of both sides is treated as upsampling blur; color outside\n   // that range is real detail (thin colored lines, text) and is kept.\n   vec2 inside=step(min(cA,cB)-2./255.,cur)*step(cur,max(cA,cB)+2./255.);\n   vec2 weight=chroma*smoothstep(4./255.,12./255.,abs(span))*inside;\n   vec2 cb_cr=mix(cur,pred,weight);\n   float Bc=cb_cr.x+Y,Rc=cb_cr.y+Y;\n   result=vec3(Rc,(Y-.2126*Rc-.0722*Bc)/.7152,Bc);\n  }\n }\n #endif\n #if SPATIAL_DETAIL\n if(detail>0.){\n  // Reuse center/cross samples; fetch only diagonals and distance-2 cross.\n  vec3 w[8]=vec3[8](at(p+vec2(-1,-1)),at(p+vec2(1,-1)),at(p+vec2(-1,1)),at(p+vec2(1,1)),at(p+vec2(2,0)),at(p-vec2(2,0)),at(p+vec2(0,2)),at(p-vec2(0,2)));\n  float lo=min(min(lum(c),min(lum(west),lum(east))),min(lum(south),lum(north))),hi=max(max(lum(c),max(lum(west),lum(east))),max(lum(south),lum(north)));\n  for(int i=0;i<4;i++){float l=lum(w[i]);lo=min(lo,l);hi=max(hi,l);}\n  // Cleanup/deband already smoothed this pixel: do not restore what they removed.\n  float untouched=1.-smoothstep(.5/255.,2./255.,peak(result-c));\n  // Luma-only detail: no colored fringes. Coring grows near strong edges so\n  // encoder ringing/mosquito noise is not amplified with real texture. The\n  // wide range (5x5 cross + ring) finds strong edges up to ~3 px away.\n  float L=lum(result),range=hi-lo,wLo=lo,wHi=hi;\n  for(int i=4;i<8;i++){float l=lum(w[i]);wLo=min(wLo,l);wHi=max(wHi,l);}\n  float fine=lum(c)-.25*(lum(west)+lum(east)+lum(south)+lum(north));\n  highp vec2 size=vec2(textureSize(source,0)),uv=(p+.5)/size;float ring=0.;\n  for(int i=0;i<8;i++){\n   vec2 d=i==0?vec2(3.5,.5):i==1?vec2(-3.5,-.5):i==2?vec2(.5,-3.5):i==3?vec2(-.5,3.5):i==4?vec2(2.5):i==5?vec2(-2.5):i==6?vec2(2.5,-2.5):vec2(-2.5,2.5);\n   float l=lum(texture(source,uv+d/size).rgb);ring+=l;wLo=min(wLo,l);wHi=max(wHi,l);\n  }\n  float clarity=lum(c)-ring/8.;\n  float t=1.5/255.+.06*range+.04*(wHi-wLo);\n  fine=sign(fine)*max(abs(fine)-t,0.);clarity=sign(clarity)*max(abs(clarity)-t,0.);\n  float dL=detail*untouched*(1.2*fine+.8*clarity*(1.-smoothstep(.15,.4,wHi-wLo)));\n  float margin=detail*2./255.;\n  // Bound new overshoot only; never pull an existing value back.\n  result+=clamp(L+dL,min(L,lo-margin),max(L,hi+margin))-L;\n }\n #endif\n #if SPATIAL_ANTIALIAS\n if(antialias>0.){\n  // Same directional AA as antialias.glsl, fused here when temporal is off:\n  // saves a full-frame pass and render target (memory bandwidth on iGPUs).\n  // Direction and blend come from the source; the blend is applied as a delta.\n  float nw=lum(at(p+vec2(-1,1))),ne=lum(at(p+vec2(1,1))),sw=lum(at(p+vec2(-1,-1))),se=lum(at(p+vec2(1,-1)));\n  float mid=lum(c),lo=min(mid,min(min(nw,ne),min(sw,se))),hi=max(mid,max(max(nw,ne),max(sw,se)));\n  // Edge tangent: the diagonal gradient (ne+se-nw-sw, nw+ne-sw-se) turned 90 degrees, so the two\n  // samples lie along the edge, not across it (v10.1: the y sign was mirrored, blurring across).\n  vec2 dir=vec2(-(nw+ne-sw-se),ne+se-nw-sw);\n  float major=max(abs(dir.x),abs(dir.y));\n  float weight=antialias*smoothstep(.04,.15,hi-lo)*smoothstep(.05,.35,min(abs(dir.x),abs(dir.y))/max(major,1e-5));\n  if(weight>0.){\n   highp vec2 size=vec2(textureSize(source,0)),uv=(p+.5)/size,d=dir/max(major,1e-5)/size*.5;\n   vec3 smoothColor=(texture(source,uv-d).rgb+texture(source,uv+d).rgb)*.5;\n   float sl=lum(smoothColor);\n   // Audit C03: result already carries the other filters, so the delta is bounded on it: the AA never pushes\n   // the luma of the result past the source neighborhood (new overshoot only; an existing value is kept).\n   if(sl>=lo&&sl<=hi){vec3 delta=(smoothColor-c)*weight;float L=lum(result),dl=lum(delta),target=clamp(L+dl,min(L,lo),max(L,hi));\n    result+=abs(dl)>1e-5?delta*((target-L)/dl):delta;}\n  }\n }\n #endif\n // On devices without float color targets, dither before this first quantization.\n #if SPATIAL_DEBAND\n if(quantize&&deband>0.)result+=(fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5)/255.;\n #endif\n fragColor=vec4(clamp(result,0.,1.),1.);\n}\n", "temporal": "#version 300 es\nprecision highp float;\nprecision highp sampler2D;\nuniform sampler2D source, history, motion;\nuniform float temporal;\nout vec4 fragColor;\n// Outputs the source blended with the motion-compensated history, clamped to the 3x3 neighborhood.\nvoid main(){\n vec2 size=vec2(textureSize(source,0)),uv=gl_FragCoord.xy/size;\n vec3 c=texture(source,uv).rgb,lo=c,hi=c;\n for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){\n  vec3 n=texture(source,uv+vec2(x,y)/size).rgb;lo=min(lo,n);hi=max(hi,n);\n }\n vec3 field=texture(motion,uv).rgb;\n vec2 offset=(round(field.xy*255.)-128.)*.5;\n vec2 prevUV=uv+offset/size;\n vec3 old=texture(history,prevUV).rgb;\n float disagreement=max(max(abs(old.r-c.r),abs(old.g-c.g)),abs(old.b-c.b));\n float confidence=field.z*(1.-smoothstep(.02,.08,disagreement));\n if(any(lessThan(prevUV,vec2(0)))||any(greaterThan(prevUV,vec2(1))))confidence=0.;\n // Neighborhood clamp prevents old edges becoming trails or invented textures.\n old=clamp(old,lo-vec3(.004),hi+vec3(.004));\n fragColor=vec4(mix(c,old,temporal*confidence*.35),1.);\n}\n", "nnFeatures": "#version 300 es\nprecision highp float;\nprecision highp sampler2D;\nuniform sampler2D source;\nlayout(location=0) out vec4 featA;\nlayout(location=1) out vec4 featB;\nfloat Y(ivec2 p){return dot(texelFetch(source,clamp(p,ivec2(0),textureSize(source,0)-1),0).rgb,vec3(.2126,.7152,.0722));}\nvoid main(){ivec2 p=ivec2(gl_FragCoord.xy);\n vec4 hA=vec4(-0.226349,0.014705,0.006476,0.059624),hB=vec4(0.196681,-0.118776,0.014316,0.082932);float y;\n y=Y(p+ivec2(-1,-1));hA+=y*vec4(-0.157775,0.206327,0.434315,-0.279666);hB+=y*vec4(0.221413,-0.694872,0.093376,-0.538916);\n y=Y(p+ivec2(0,-1));hA+=y*vec4(-0.438596,0.246507,-0.337733,0.369609);hB+=y*vec4(-0.39346,-0.088393,0.514404,0.554256);\n y=Y(p+ivec2(1,-1));hA+=y*vec4(0.522971,0.3702,0.639016,-0.536868);hB+=y*vec4(0.07824,0.185036,-0.657592,0.70837);\n y=Y(p+ivec2(-1,0));hA+=y*vec4(-0.730832,-0.233706,0.42366,0.846775);hB+=y*vec4(-0.222371,-0.043975,-0.332283,-0.743265);\n y=Y(p+ivec2(0,0));hA+=y*vec4(-0.150888,0.408999,-0.659478,-0.365631);hB+=y*vec4(-1.388277,-0.823962,-0.268284,-0.802107);\n y=Y(p+ivec2(1,0));hA+=y*vec4(-1.056894,-0.842843,-0.174905,-0.26866);hB+=y*vec4(-0.053229,-0.506229,0.888183,0.175313);\n y=Y(p+ivec2(-1,1));hA+=y*vec4(-1.16294,-1.021929,0.190978,-0.160122);hB+=y*vec4(0.237714,-0.595438,-0.590489,0.173089);\n y=Y(p+ivec2(0,1));hA+=y*vec4(-0.953225,0.951,-0.07258,0.695426);hB+=y*vec4(0.172909,-0.472019,-0.1812,0.241279);\n y=Y(p+ivec2(1,1));hA+=y*vec4(-0.587355,-0.075366,-0.419964,-0.358507);hB+=y*vec4(0.174139,-0.177389,0.529243,0.159632);\n hA=max(hA,0.);hB=max(hB,0.);\n featA=max(vec4(0.025083,-0.005039,-0.060359,0.064819)+mat4(-0.621943,-0.463344,-0.115933,0.376332,-0.393935,-0.144085,-0.640372,-0.800653,-1.427048,0.260171,0.45471,-0.32547,0.45035,-0.165235,0.234294,-0.336041)*hA+mat4(-0.465179,-0.608917,-0.235469,0.379221,0.641487,-0.850979,-0.013973,-0.49559,0.025351,0.824426,0.423167,-0.268448,-0.549956,0.701361,0.319914,-0.337372)*hB,0.);\n featB=max(vec4(0.020966,-0.007923,0.005142,0.038897)+mat4(-0.037735,-0.190399,0.240126,-0.067749,0.437672,0.034552,-0.091689,0.037419,0.17063,-0.014929,0.061535,-0.013824,-0.149559,0.529273,0.026754,-0.18008)*hA+mat4(-1.681177,0.105725,-0.030044,0.226267,0.306316,-0.170306,0.534302,-0.007676,-0.225442,0.261837,-0.797967,-1.462143,0.689266,0.88499,0.075893,-0.010657)*hB,0.);\n}\n", "nnApply": "#version 300 es\nprecision highp float;\nprecision highp sampler2D;\nuniform sampler2D source,featA,featB;\nuniform float strength;\nout vec4 fragColor;\nvoid main(){ivec2 p=ivec2(gl_FragCoord.xy),m=textureSize(source,0)-1;float d=-0.001243;\n {ivec2 q=clamp(p+ivec2(-1,-1),ivec2(0),m);d+=dot(texelFetch(featA,q,0),vec4(0.037956,0.00161,5e-06,-0.025074))+dot(texelFetch(featB,q,0),vec4(-0.02408,0.018034,-0.106278,0.06329));}\n {ivec2 q=clamp(p+ivec2(0,-1),ivec2(0),m);d+=dot(texelFetch(featA,q,0),vec4(-0.035505,0.034456,0.003953,0.118791))+dot(texelFetch(featB,q,0),vec4(0.010837,-0.026097,-0.028258,-0.03518));}\n {ivec2 q=clamp(p+ivec2(1,-1),ivec2(0),m);d+=dot(texelFetch(featA,q,0),vec4(-0.03049,-0.018461,0.041689,-0.108793))+dot(texelFetch(featB,q,0),vec4(0.010782,-0.002217,-0.072839,-0.080931));}\n {ivec2 q=clamp(p+ivec2(-1,0),ivec2(0),m);d+=dot(texelFetch(featA,q,0),vec4(0.049853,-0.006694,0.05851,-0.119233))+dot(texelFetch(featB,q,0),vec4(0.006983,-0.019536,-0.198451,0.127994));}\n {ivec2 q=clamp(p+ivec2(0,0),ivec2(0),m);d+=dot(texelFetch(featA,q,0),vec4(0.049783,-0.037383,-0.04415,-0.044615))+dot(texelFetch(featB,q,0),vec4(-0.023085,0.035699,-0.07822,0.01058));}\n {ivec2 q=clamp(p+ivec2(1,0),ivec2(0),m);d+=dot(texelFetch(featA,q,0),vec4(0.019708,-0.029916,0.051002,-0.002716))+dot(texelFetch(featB,q,0),vec4(0.003588,-0.010781,-0.050707,-0.038427));}\n {ivec2 q=clamp(p+ivec2(-1,1),ivec2(0),m);d+=dot(texelFetch(featA,q,0),vec4(-0.001052,-0.01583,0.031577,0.070275))+dot(texelFetch(featB,q,0),vec4(0.03957,-0.005504,-0.093555,-0.078156));}\n {ivec2 q=clamp(p+ivec2(0,1),ivec2(0),m);d+=dot(texelFetch(featA,q,0),vec4(-0.020044,-0.022556,0.023078,0.110389))+dot(texelFetch(featB,q,0),vec4(0.025218,0.022058,-0.119821,0.046273));}\n {ivec2 q=clamp(p+ivec2(1,1),ivec2(0),m);d+=dot(texelFetch(featA,q,0),vec4(-0.032938,0.012272,-0.004361,-0.02909))+dot(texelFetch(featB,q,0),vec4(0.00613,0.00159,-0.068138,0.020778));}\n vec3 c=texelFetch(source,p,0).rgb;\n // Luma correction applied to all channels: chroma is left to the chroma stage.\n fragColor=vec4(clamp(c+vec3(strength*d),0.,1.),1);\n}\n", "cas": "#version 300 es\nprecision highp float;\nprecision highp sampler2D;uniform sampler2D data;uniform vec2 iResolution;const int FILTER_UNSHARP_MASKING = 1;const int FILTER_CAS = 2;const float CAS_CONTRAST_PEAK = 0.8 * -3.0 + 8.0;const vec3 LUMINOSITY_FACTOR = vec3(0.299, 0.587, 0.114);uniform int filterId;uniform bool qualityMode;uniform float sharpenFactor;uniform float brightness;uniform float contrast;uniform float saturation;out vec4 fragColor;uniform float shadows,deband;uniform bool diagnostic;\nvec3 finishColor(vec3 c){\n float l=dot(c,vec3(.2126,.7152,.0722));\n c+=shadows*pow(max(0.,1.-l),3.)*.15;\n float noise=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;\n // Full half-LSB dither preserves fractional levels; scaling it by filter strength\n // would bias rounding. Integer black/white remain unchanged after quantization.\n if(deband>0.)c+=noise/255.;\n if(diagnostic)c=mix(c,vec3(1,0,.75),.65);\n return clamp(c,0.,1.);\n}\n// Outputs the source with saturation and contrast, then finishColor (shadows, dither, diagnostic tint).\n\nvec3 clarityBoost(sampler2D tex, vec2 coord, vec3 e) {vec2 texelSize = 1.0 / vec2(textureSize(tex, 0));vec3 b = texture(tex, coord + texelSize * vec2(0, 1)).rgb;vec3 d = texture(tex, coord + texelSize * vec2(-1, 0)).rgb;vec3 f = texture(tex, coord + texelSize * vec2(1, 0)).rgb;vec3 h = texture(tex, coord + texelSize * vec2(0, -1)).rgb;vec3 a;vec3 c;vec3 g;vec3 i;if (filterId == FILTER_UNSHARP_MASKING || qualityMode) {a = texture(tex, coord + texelSize * vec2(-1, 1)).rgb;c = texture(tex, coord + texelSize * vec2(1, 1)).rgb;g = texture(tex, coord + texelSize * vec2(-1, -1)).rgb;i = texture(tex, coord + texelSize * vec2(1, -1)).rgb;}if (filterId == FILTER_UNSHARP_MASKING) {vec3 gaussianBlur = (a + c + g + i) * 1.0 + (b + d + f + h) * 2.0 + e * 4.0;gaussianBlur /= 16.0;return e + (e - gaussianBlur) * sharpenFactor / 3.0;}vec3 minRgb = min(min(min(d, e), min(f, b)), h);vec3 maxRgb = max(max(max(d, e), max(f, b)), h);if (qualityMode) {minRgb += min(min(a, c), min(g, i));maxRgb += max(max(a, c), max(g, i));}vec3 reciprocalMaxRgb = 1.0 / max(maxRgb, vec3(1e-6));vec3 amplifyRgb = clamp(min(minRgb, 2.0 - maxRgb) * reciprocalMaxRgb, 0.0, 1.0);amplifyRgb = inversesqrt(max(amplifyRgb, vec3(1e-6)));vec3 weightRgb = -(1.0 / (amplifyRgb * CAS_CONTRAST_PEAK));vec3 reciprocalWeightRgb = 1.0 / (4.0 * weightRgb + 1.0);vec3 window = b + d + f + h;vec3 outColor = clamp((window * weightRgb + e) * reciprocalWeightRgb, 0.0, 1.0);return mix(e, outColor, sharpenFactor / 2.0);}void main() {vec2 uv = gl_FragCoord.xy / iResolution.xy;vec3 color = texture(data, uv).rgb;if (sharpenFactor > 0.0) {color = clarityBoost(data, uv, color);}color = mix(vec3(dot(color, LUMINOSITY_FACTOR)), color, saturation);color = contrast * (color - 0.5) + 0.5;color = brightness * color;fragColor = vec4(finishColor(color), 1.0);}", "casFiltered": "#version 300 es\nprecision highp float;\nprecision highp sampler2D;uniform sampler2D data;uniform vec2 iResolution;const int FILTER_UNSHARP_MASKING = 1;const int FILTER_CAS = 2;const float CAS_CONTRAST_PEAK = 0.8 * -3.0 + 8.0;const vec3 LUMINOSITY_FACTOR = vec3(0.299, 0.587, 0.114);uniform int filterId;uniform bool qualityMode;uniform float sharpenFactor;uniform float brightness;uniform float contrast;uniform float saturation;out vec4 fragColor;uniform float shadows,deband;uniform bool diagnostic;\nvec3 finishColor(vec3 c){\n float l=dot(c,vec3(.2126,.7152,.0722));\n c+=shadows*pow(max(0.,1.-l),3.)*.15;\n float noise=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;\n // Full half-LSB dither preserves fractional levels; scaling it by filter strength\n // would bias rounding. Integer black/white remain unchanged after quantization.\n if(deband>0.)c+=noise/255.;\n if(diagnostic)c=mix(c,vec3(1,0,.75),.65);\n return clamp(c,0.,1.);\n}\n// Outputs the source with saturation and contrast, then finishColor (shadows, dither, diagnostic tint).\n\nuniform float haloMargin,noiseFloor;uniform bool lumaSharpen;\nvec3 limitSharpen(vec3 center,vec3 sharpened,vec3 lo,vec3 hi){\n float range=max(max(hi.r-lo.r,hi.g-lo.g),hi.b-lo.b);\n float detail=smoothstep(noiseFloor,noiseFloor+4.0/255.0,range);\n vec3 result=clamp(mix(center,sharpened,detail),lo-vec3(haloMargin),hi+vec3(haloMargin));\n if(lumaSharpen)result=clamp(center+vec3(dot(result-center,vec3(0.2126,0.7152,0.0722))),0.0,1.0);\n return result;\n}\nvec3 clarityBoost(sampler2D tex, vec2 coord, vec3 e) {vec2 texelSize = 1.0 / vec2(textureSize(tex, 0));vec3 b = texture(tex, coord + texelSize * vec2(0, 1)).rgb;vec3 d = texture(tex, coord + texelSize * vec2(-1, 0)).rgb;vec3 f = texture(tex, coord + texelSize * vec2(1, 0)).rgb;vec3 h = texture(tex, coord + texelSize * vec2(0, -1)).rgb;vec3 a;vec3 c;vec3 g;vec3 i;if (filterId == FILTER_UNSHARP_MASKING || qualityMode) {a = texture(tex, coord + texelSize * vec2(-1, 1)).rgb;c = texture(tex, coord + texelSize * vec2(1, 1)).rgb;g = texture(tex, coord + texelSize * vec2(-1, -1)).rgb;i = texture(tex, coord + texelSize * vec2(1, -1)).rgb;}if (filterId == FILTER_UNSHARP_MASKING) {vec3 gaussianBlur = (a + c + g + i) * 1.0 + (b + d + f + h) * 2.0 + e * 4.0;gaussianBlur /= 16.0;return limitSharpen(e,e + (e - gaussianBlur) * sharpenFactor / 3.0,min(min(min(d,e),min(f,b)),h),max(max(max(d,e),max(f,b)),h));}vec3 minRgb = min(min(min(d, e), min(f, b)), h);vec3 maxRgb = max(max(max(d, e), max(f, b)), h);if (qualityMode) {minRgb += min(min(a, c), min(g, i));maxRgb += max(max(a, c), max(g, i));}vec3 reciprocalMaxRgb = 1.0 / max(maxRgb, vec3(1e-6));vec3 amplifyRgb = clamp(min(minRgb, 2.0 - maxRgb) * reciprocalMaxRgb, 0.0, 1.0);amplifyRgb = inversesqrt(max(amplifyRgb, vec3(1e-6)));vec3 weightRgb = -(1.0 / (amplifyRgb * CAS_CONTRAST_PEAK));vec3 reciprocalWeightRgb = 1.0 / (4.0 * weightRgb + 1.0);vec3 window = b + d + f + h;vec3 outColor = clamp((window * weightRgb + e) * reciprocalWeightRgb, 0.0, 1.0);return limitSharpen(e,mix(e, outColor, sharpenFactor / 2.0),min(min(min(d,e),min(f,b)),h),max(max(max(d,e),max(f,b)),h));}void main() {vec2 uv = gl_FragCoord.xy / iResolution.xy;vec3 color = texture(data, uv).rgb;if (sharpenFactor > 0.0) {color = clarityBoost(data, uv, color);}color = mix(vec3(dot(color, LUMINOSITY_FACTOR)), color, saturation);color = contrast * (color - 0.5) + 0.5;color = brightness * color;fragColor = vec4(finishColor(color), 1.0);}"};
globalThis.BxWgsl={"antialias": "// WGSL port of src/shaders/antialias.glsl, GL frame: the separate AA pass after temporal.\nstruct Params {amount:f32, pad0:f32, pad1:f32, pad2:f32};\n@group(0) @binding(0) var<uniform> u:Params;\n// Rec.709 luma of c.\nfn luminance(c:vec3f)->f32{return dot(c,vec3f(.2126,.7152,.0722));}\n// Outputs the source with high-contrast diagonal edges blended along the edge, weighted by amount.\n@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{\n let stepSize=1./vec2f(sourceSize());let uv=fragGL(position,f32(sourceSize().y))*stepSize;\n let center=sampleGL(uv).rgb;\n let nw=luminance(sampleGL(uv+vec2f(-1,1)*stepSize).rgb);let ne=luminance(sampleGL(uv+vec2f(1,1)*stepSize).rgb);\n let sw=luminance(sampleGL(uv+vec2f(-1,-1)*stepSize).rgb);let se=luminance(sampleGL(uv+vec2f(1,-1)*stepSize).rgb);\n let mid=luminance(center);let lo=min(mid,min(min(nw,ne),min(sw,se)));let hi=max(mid,max(max(nw,ne),max(sw,se)));\n let contrast=hi-lo;\n // Edge tangent: the diagonal gradient turned 90 degrees, so both samples lie along the edge.\n var direction=vec2f(-(nw+ne-sw-se),ne+se-nw-sw);\n let major=max(abs(direction.x),abs(direction.y));\n let diagonal=min(abs(direction.x),abs(direction.y))/max(major,.00001);\n let weight=u.amount*smoothstep(.04,.15,contrast)*smoothstep(.05,.35,diagonal);\n if(weight<=0.){return vec4f(center,1);}\n direction=direction/max(major,.00001)*stepSize;\n var smoothColor=(sampleGL(uv-direction*.5).rgb+sampleGL(uv+direction*.5).rgb)*.5;\n // Clamp to the observed neighborhood: no new ringing.\n let smoothLum=luminance(smoothColor);\n if(smoothLum<lo||smoothLum>hi){smoothColor=center;}\n return vec4f(mix(center,smoothColor,weight),1);}\n", "cas": "// WGSL port of the sharpening pass, in the GL frame (common.wgsl): Better xCloud's CAS/USM shader as\n// tools/build.py patches it ('cas': texel size from the source, guarded reciprocals, finishColor) and,\n// with LIMIT, 'casFiltered' (halo bound from the selected strength, noise floor, luma-only sharpening).\n// filterId and qualityMode stay uniforms, as in GLSL.\nstruct Params {iResolution:vec2f, sharpenFactor:f32, brightness:f32, contrast:f32, saturation:f32, shadows:f32, deband:f32,\n haloMargin:f32, noiseFloor:f32, filterId:f32, qualityMode:f32, lumaSharpen:f32, diag:f32, pad0:f32, pad1:f32};\n@group(0) @binding(0) var<uniform> u:Params;\noverride LIMIT:bool=true;\nconst CAS_CONTRAST_PEAK=0.8*-3.0+8.0;\nconst LUMINOSITY_FACTOR=vec3f(0.299,0.587,0.114);\n// Keeps sharpening only above the noise floor, within [lo,hi] +- haloMargin; luma-only when lumaSharpen.\nfn limitSharpen(center:vec3f,sharpened:vec3f,lo:vec3f,hi:vec3f)->vec3f{\n let range=max(max(hi.r-lo.r,hi.g-lo.g),hi.b-lo.b);\n let detail=smoothstep(u.noiseFloor,u.noiseFloor+4.0/255.0,range);\n var result=clamp(mix(center,sharpened,detail),lo-vec3f(u.haloMargin),hi+vec3f(u.haloMargin));\n if(u.lumaSharpen>.5){result=clamp(center+vec3f(dot(result-center,vec3f(0.2126,0.7152,0.0722))),vec3f(0),vec3f(1));}\n return result;}\n// limitSharpen with the cross-neighborhood min/max when LIMIT; otherwise returns sharpened as is.\nfn limited(e:vec3f,sharpened:vec3f,b:vec3f,d:vec3f,f:vec3f,h:vec3f)->vec3f{\n if(!LIMIT){return sharpened;}\n return limitSharpen(e,sharpened,min(min(min(d,e),min(f,b)),h),max(max(max(d,e),max(f,b)),h));}\n// Better xCloud sharpening of e at coord: USM (filterId 1) or CAS, scaled by sharpenFactor, then limited.\nfn clarityBoost(coord:vec2f,e:vec3f)->vec3f{\n let texelSize=1.0/vec2f(sourceSize());\n let b=sampleGL(coord+texelSize*vec2f(0,1)).rgb;let d=sampleGL(coord+texelSize*vec2f(-1,0)).rgb;\n let f=sampleGL(coord+texelSize*vec2f(1,0)).rgb;let h=sampleGL(coord+texelSize*vec2f(0,-1)).rgb;\n var a=vec3f(0);var c=vec3f(0);var g=vec3f(0);var i=vec3f(0);\n let usm=u.filterId<1.5;let quality=u.qualityMode>.5;\n if(usm||quality){\n  a=sampleGL(coord+texelSize*vec2f(-1,1)).rgb;c=sampleGL(coord+texelSize*vec2f(1,1)).rgb;\n  g=sampleGL(coord+texelSize*vec2f(-1,-1)).rgb;i=sampleGL(coord+texelSize*vec2f(1,-1)).rgb;}\n if(usm){\n  var gaussianBlur=(a+c+g+i)*1.0+(b+d+f+h)*2.0+e*4.0;\n  gaussianBlur/=16.0;\n  return limited(e,e+(e-gaussianBlur)*u.sharpenFactor/3.0,b,d,f,h);}\n var minRgb=min(min(min(d,e),min(f,b)),h);\n var maxRgb=max(max(max(d,e),max(f,b)),h);\n if(quality){minRgb+=min(min(a,c),min(g,i));maxRgb+=max(max(a,c),max(g,i));}\n let reciprocalMaxRgb=1.0/max(maxRgb,vec3f(1e-6));\n var amplifyRgb=clamp(min(minRgb,2.0-maxRgb)*reciprocalMaxRgb,vec3f(0),vec3f(1));\n amplifyRgb=inverseSqrt(max(amplifyRgb,vec3f(1e-6)));\n let weightRgb=-(1.0/(amplifyRgb*CAS_CONTRAST_PEAK));\n let reciprocalWeightRgb=1.0/(4.0*weightRgb+1.0);\n let window=b+d+f+h;\n let outColor=clamp((window*weightRgb+e)*reciprocalWeightRgb,vec3f(0),vec3f(1));\n return limited(e,mix(e,outColor,u.sharpenFactor/2.0),b,d,f,h);}\n// Outputs the sharpened (sharpenFactor > 0) source with saturation, contrast, brightness and finishColor.\n@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{\n let fc=fragGL(position,u.iResolution.y);let uv=fc/u.iResolution;\n var color=sampleGL(uv).rgb;\n if(u.sharpenFactor>0.0){color=clarityBoost(uv,color);}\n color=mix(vec3f(dot(color,LUMINOSITY_FACTOR)),color,u.saturation);\n color=u.contrast*(color-0.5)+0.5;\n color=u.brightness*color;\n return vec4f(finishColor(color,fc,u.shadows,u.deband,u.diag>.5),1.0);}\n", "common": "// Prelude of every WGSL pass (Spec 4, docs/spec4-webgpu.md), prepended by the WebGPU renderer.\n//\n// GL frame: the WebGL2 engine uploads the frame with UNPACK_FLIP_Y, so texture row 0 and gl_FragCoord.y = 0\n// are the bottom of the image. WebGPU textures, the canvas and @builtin(position) start at the top. Every\n// pass works in the GL frame (fragGL, fetchGL, sampleGL) and flips only to read or write a texel, so the\n// asymmetric offsets (deband taps, SGSR's +0.5 row) and the dither pattern give the GLSL bytes. Each stored\n// texture is then the GL one upside down, and the canvas, whose row 0 is the top, shows the same image.\n//\n// The renderer replaces SRC_TYPE, LOAD( and SAMPLE( before compiling: texture_2d<f32> for a texture,\n// texture_external for a video frame imported without a copy.\n@group(0) @binding(1) var source:SRC_TYPE;\n@group(0) @binding(2) var linearSampler:sampler;\n\n// Full-screen triangle: vertex i of one triangle covering the whole viewport.\n@vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{\n let xy=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(xy[i],0,1);}\n\n// Size in texels of the bound source texture.\nfn sourceSize()->vec2i{return vec2i(textureDimensions(source));}\n// gl_FragCoord.xy of a pass whose output has outH rows.\nfn fragGL(position:vec4f,outH:f32)->vec2f{return vec2f(position.x,outH-position.y);}\n// texelFetch in the GL frame: clamp to the edge, then flip the row.\nfn fetchGL(p:vec2i)->vec4f{let s=sourceSize();let q=clamp(p,vec2i(0),s-1);return LOAD(vec2i(q.x,s.y-1-q.y));}\n// texture() in the GL frame (v from the bottom): bilinear, clamped to the edge.\nfn sampleGL(uv:vec2f)->vec4f{return SAMPLE(vec2f(uv.x,1.-uv.y));}\n\n// finishColor of src/shaders/finish.glsl, fused into the last pass: shadows, a half-LSB dither on\n// gl_FragCoord (fc) and the diagnostic tint.\nfn finishColor(c0:vec3f,fc:vec2f,shadows:f32,deband:f32,diag:bool)->vec3f{\n var c=c0;let l=dot(c,vec3f(.2126,.7152,.0722));\n c+=shadows*pow(max(0.,1.-l),3.)*.15;\n let noise=fract(52.9829189*fract(dot(fc,vec2f(.06711056,.00583715))))-.5;\n if(deband>0.){c+=noise/255.;}\n if(diag){c=mix(c,vec3f(1,0,.75),.65);}\n return clamp(c,vec3f(0),vec3f(1));}\n", "copy": "// Same-size copy: the decoded frame (texture_external, converted to RGB once) into the RGBA8 input\n// texture, top row first, or a stored frame to the canvas. No GL frame needed: both sides are top-first.\n@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{return vec4f(LOAD(vec2i(position.xy)).rgb,1);}\n", "cut": "// WGSL port of src/shaders/cut.glsl: source = quarter-size raw frame, t1 = the previous one (multi.wgsl).\n// Outputs in R the mean luma difference of a 16x16 sample grid between the two frames (scene cut).\n@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{var difference=0.;\n for(var y=0;y<16;y++){for(var x=0;x<16;x++){let uv=(vec2f(f32(x),f32(y))+.5)/16.;\n  let d=abs(sampleGL(uv).rgb-sampleTexGL(t1,uv).rgb);difference+=dot(d,vec3f(.2126,.7152,.0722))/256.;}}\n return vec4f(difference,0,0,1);}\n", "downsample": "// WGSL port of src/shaders/downsample.glsl (audit C07), GL frame: quarter-size input of the motion search.\nstruct Params {outputSize:vec2f, pad:vec2f};\n@group(0) @binding(0) var<uniform> u:Params;\n// Outputs the 4-tap box average of the source around the point copy would sample, at outputSize.\n@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{\n let size=vec2f(sourceSize());let center=fragGL(position,u.outputSize.y)/u.outputSize*size;var sum=vec3f(0);\n for(var i=0;i<4;i++){let o=vec2f(select(1.,-1.,i==0||i==2),select(1.,-1.,i<2));sum+=sampleGL((center+o)/size).rgb;}\n return vec4f(sum*.25,1);}\n", "easu": "// WGSL port of src/shaders/easu.glsl (FSR 1 EASU), same math in the GL frame (common.wgsl).\n//\n// FidelityFX Super Resolution Sample\n//\n// Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.\n// Permission is hereby granted, free of charge, to any person obtaining a copy\n// of this software and associated documentation files(the \"Software\"), to deal\n// in the Software without restriction, including without limitation the rights\n// to use, copy, modify, merge, publish, distribute, sublicense, and / or sell\n// copies of the Software, and to permit persons to whom the Software is\n// furnished to do so, subject to the following conditions :\n// The above copyright notice and this permission notice shall be included in\n// all copies or substantial portions of the Software.\n// THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\n// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\n// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.IN NO EVENT SHALL THE\n// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\n// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\n// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN\n// THE SOFTWARE.\nstruct Params {outputSize:vec2f, pad:vec2f};\n@group(0) @binding(0) var<uniform> u:Params;\n// 1/x with x floored at 1e-8, so a zero denominator never yields inf.\nfn safeRcp(x:f32)->f32{return 1./max(x,1e-8);}\n// inverseSqrt(x) with x floored at 1e-8.\nfn safeRsq(x:f32)->f32{return inverseSqrt(max(x,1e-8));}\n// Component-wise minimum of three colors.\nfn min3(a:vec3f,b:vec3f,c:vec3f)->vec3f{return min(a,min(b,c));}\n// Component-wise maximum of three colors.\nfn max3(a:vec3f,b:vec3f,c:vec3f)->vec3f{return max(a,max(b,c));}\n// No textureGather on the GL side: each texel once (RGB), split per channel in gather order.\nstruct Gather {r:vec4f, g:vec4f, b:vec4f};\n// textureGather of R, G and B for the 2x2 texels around uv, from four texel loads (GL frame).\nfn gatherRGB(uv:vec2f)->Gather{let p=vec2i(floor(uv*vec2f(sourceSize())-.5));\n let t0=fetchGL(p+vec2i(0,1)).rgb;let t1=fetchGL(p+vec2i(1,1)).rgb;let t2=fetchGL(p+vec2i(1,0)).rgb;let t3=fetchGL(p).rgb;\n return Gather(vec4f(t0.r,t1.r,t2.r,t3.r),vec4f(t0.g,t1.g,t2.g,t3.g),vec4f(t0.b,t1.b,t2.b,t3.b));}\n// FsrEasuTapF: color (xyz) and weight (w) accumulated together.\nfn tapF(acc:ptr<function,vec4f>,off:vec2f,dir:vec2f,len:vec2f,lob:f32,clp:f32,c:vec3f){\n var v=vec2f(off.x*dir.x+off.y*dir.y,off.x*(-dir.y)+off.y*dir.x);\n v*=len;\n let d2=min(v.x*v.x+v.y*v.y,clp);\n var wB=(2./5.)*d2-1.;var wA=lob*d2-1.;\n wB*=wB;wA*=wA;\n wB=(25./16.)*wB-(25./16.-1.);\n let w=wB*wA;\n *acc+=vec4f(c*w,w);}\n// FsrEasuSetF: bilinear-weighted direction and length.\nfn setF(dir:ptr<function,vec2f>,len:ptr<function,f32>,pp:vec2f,biS:bool,biT:bool,biU:bool,biV:bool,lA:f32,lB:f32,lC:f32,lD:f32,lE:f32){\n var w=0.;\n if(biS){w=(1.-pp.x)*(1.-pp.y);}\n if(biT){w=pp.x*(1.-pp.y);}\n if(biU){w=(1.-pp.x)*pp.y;}\n if(biV){w=pp.x*pp.y;}\n let dc=lD-lC;let cb=lC-lB;\n var lenX=safeRcp(max(abs(dc),abs(cb)));\n let dirX=lD-lB;\n lenX=saturate(abs(dirX)*lenX);lenX*=lenX;\n let ec=lE-lC;let ca=lC-lA;\n var lenY=safeRcp(max(abs(ec),abs(ca)));\n let dirY=lE-lA;\n lenY=saturate(abs(dirY)*lenY);lenY*=lenY;\n *dir+=vec2f(dirX*w,dirY*w);\n *len+=lenX*w;*len+=lenY*w;}\n// FSR 1 EASU: 12-tap edge-adaptive upscaled color of output pixel ip, deringed to the 2x2 min/max.\nfn easu(ip:vec2f,con0:vec4f,con1:vec4f,con2:vec4f,con3:vec4f)->vec3f{\n var pp=ip*con0.xy+con0.zw;\n let fp=floor(pp);\n pp-=fp;\n // 12-tap kernel: b c / e f g h / i j k l / n o.\n let p0=fp*con1.xy+con1.zw;\n let p1=p0+con2.xy;let p2=p0+con2.zw;let p3=p0+con3.xy;\n let bczz=gatherRGB(p0);let ijfe=gatherRGB(p1);let klhg=gatherRGB(p2);let zzon=gatherRGB(p3);\n let bczzL=bczz.b*.5+(bczz.r*.5+bczz.g);\n let ijfeL=ijfe.b*.5+(ijfe.r*.5+ijfe.g);\n let klhgL=klhg.b*.5+(klhg.r*.5+klhg.g);\n let zzonL=zzon.b*.5+(zzon.r*.5+zzon.g);\n let bL=bczzL.x;let cL=bczzL.y;\n let iL=ijfeL.x;let jL=ijfeL.y;let fL=ijfeL.z;let eL=ijfeL.w;\n let kL=klhgL.x;let lL=klhgL.y;let hL=klhgL.z;let gL=klhgL.w;\n let oL=zzonL.z;let nL=zzonL.w;\n var dir=vec2f(0);var len=0.;\n setF(&dir,&len,pp,true,false,false,false,bL,eL,fL,gL,jL);\n setF(&dir,&len,pp,false,true,false,false,cL,fL,gL,hL,kL);\n setF(&dir,&len,pp,false,false,true,false,fL,iL,jL,kL,nL);\n setF(&dir,&len,pp,false,false,false,true,gL,jL,kL,lL,oL);\n // Normalize with approximation, and cleanup close to zero.\n let dir2=dir*dir;\n var dirR=dir2.x+dir2.y;\n let zro=dirR<1./32768.;\n dirR=safeRsq(dirR);\n dirR=select(dirR,1.,zro);\n dir.x=select(dir.x,1.,zro);\n dir*=vec2f(dirR);\n len=len*.5;len*=len;\n let stretch=(dir.x*dir.x+dir.y*dir.y)*safeRcp(max(abs(dir.x),abs(dir.y)));\n let len2=vec2f(1.+(stretch-1.)*len,1.+(-.5)*len);\n let lob=.5+((1./4.-.04)-.5)*len;\n let clp=safeRcp(lob);\n let min4=min(min3(vec3f(ijfe.r.z,ijfe.g.z,ijfe.b.z),vec3f(klhg.r.w,klhg.g.w,klhg.b.w),vec3f(ijfe.r.y,ijfe.g.y,ijfe.b.y)),vec3f(klhg.r.x,klhg.g.x,klhg.b.x));\n let max4=max(max3(vec3f(ijfe.r.z,ijfe.g.z,ijfe.b.z),vec3f(klhg.r.w,klhg.g.w,klhg.b.w),vec3f(ijfe.r.y,ijfe.g.y,ijfe.b.y)),vec3f(klhg.r.x,klhg.g.x,klhg.b.x));\n var acc=vec4f(0);\n tapF(&acc,vec2f(0,-1)-pp,dir,len2,lob,clp,vec3f(bczz.r.x,bczz.g.x,bczz.b.x));\n tapF(&acc,vec2f(1,-1)-pp,dir,len2,lob,clp,vec3f(bczz.r.y,bczz.g.y,bczz.b.y));\n tapF(&acc,vec2f(-1,1)-pp,dir,len2,lob,clp,vec3f(ijfe.r.x,ijfe.g.x,ijfe.b.x));\n tapF(&acc,vec2f(0,1)-pp,dir,len2,lob,clp,vec3f(ijfe.r.y,ijfe.g.y,ijfe.b.y));\n tapF(&acc,vec2f(0,0)-pp,dir,len2,lob,clp,vec3f(ijfe.r.z,ijfe.g.z,ijfe.b.z));\n tapF(&acc,vec2f(-1,0)-pp,dir,len2,lob,clp,vec3f(ijfe.r.w,ijfe.g.w,ijfe.b.w));\n tapF(&acc,vec2f(1,1)-pp,dir,len2,lob,clp,vec3f(klhg.r.x,klhg.g.x,klhg.b.x));\n tapF(&acc,vec2f(2,1)-pp,dir,len2,lob,clp,vec3f(klhg.r.y,klhg.g.y,klhg.b.y));\n tapF(&acc,vec2f(2,0)-pp,dir,len2,lob,clp,vec3f(klhg.r.z,klhg.g.z,klhg.b.z));\n tapF(&acc,vec2f(1,0)-pp,dir,len2,lob,clp,vec3f(klhg.r.w,klhg.g.w,klhg.b.w));\n tapF(&acc,vec2f(1,2)-pp,dir,len2,lob,clp,vec3f(zzon.r.z,zzon.g.z,zzon.b.z));\n tapF(&acc,vec2f(0,2)-pp,dir,len2,lob,clp,vec3f(zzon.r.w,zzon.g.w,zzon.b.w));\n // Normalize and dering.\n return min(max4,max(min4,acc.xyz*vec3f(safeRcp(acc.w))));}\n// Outputs the EASU-upscaled source color at outputSize.\n@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{\n let size=vec2f(sourceSize());let scale=size/u.outputSize;\n let con0=vec4f(scale,.5*scale-.5);let con1=vec4f(1./size,vec2f(1,-1)/size);let con2=vec4f(vec2f(-1,2)/size,vec2f(1,2)/size);let con3=vec4f(vec2f(0,4)/size,0,0);\n return vec4f(easu(fragGL(position,u.outputSize.y)-.5,con0,con1,con2,con3),1);}\n", "motion": "// WGSL port of src/shaders/motion.glsl (audits C06, C07), GL frame. source/t1: quarter-size raw frame and the previous\n// one; t2: the 1x1 scene-cut value; t3/t4: the raw frame and the previous raw frame at full size (multi.wgsl).\nstruct Params {outputSize:vec2f, validHistory:f32, pad:f32};\n@group(0) @binding(0) var<uniform> u:Params;\nvar<private> lowLuma:array<f32,5>;\nvar<private> fullLuma:array<f32,5>;\n// Rec.709 luma of c.\nfn lum(c:vec3f)->f32{return dot(c,vec3f(.2126,.7152,.0722));}\n// Tap i of the 5-tap cross: center, +x, -x, +y, -y.\nfn crossTap(i:i32)->vec2f{var c=array<vec2f,5>(vec2f(0),vec2f(1,0),vec2f(-1,0),vec2f(0,1),vec2f(0,-1));return c[i];}\n// GLSL mod (x - y * floor(x / y)); WGSL % truncates, which differs for negative candidates.\nfn glslMod(x:vec2f,y:f32)->vec2f{return x-y*floor(x/y);}\n// Mean abs luma error of the 5-tap cross at candidate (quarter-size frames); tiny bias favors short vectors.\nfn matchingError(uv:vec2f,candidate:vec2f,stepSize:vec2f)->f32{var error=0.;\n for(var i=0;i<5;i++){error+=abs(lowLuma[i]-lum(sampleTexGL(t1,uv+(crossTap(i)+candidate)*stepSize).rgb))*.2;}\n return error+length(candidate)*.00001;}\n// Mean abs luma error of the wide 5-tap cross (3 px arms) at offset, in full-size pixels.\nfn fineError(uv:vec2f,offset:vec2f)->f32{let size=sizeOf(t3);var error=0.;\n for(var i=0;i<5;i++){error+=abs(fullLuma[i]-lum(sampleTexGL(t4,uv+(crossTap(i)*3.+offset)/size).rgb))*.2;}\n return error;}\n// Outputs the motion field: xy = vector in half source pixels (128 = zero), z = confidence; zero after a cut.\n@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{\n if(u.validHistory<.5||sampleTexGL(t2,vec2f(.5)).r>.12){return vec4f(vec2f(128./255.),0,1);}\n let uv=fragGL(position,u.outputSize.y)/u.outputSize;let stepSize=1./vec2f(sourceSize());\n for(var i=0;i<5;i++){lowLuma[i]=lum(sampleGL(uv+crossTap(i)*stepSize).rgb);fullLuma[i]=lum(sampleTexGL(t3,uv+crossTap(i)*3./sizeOf(t3)).rgb);}\n var best=10.;var second=10.;var offset=vec2f(0);\n // The fine local search, then coarse offsets up to 32 source pixels.\n for(var stage=0;stage<2;stage++){for(var y=-2;y<=2;y++){for(var x=-2;x<=2;x++){\n  if(stage==1&&x==0&&y==0){continue;}\n  let candidate=vec2f(f32(x),f32(y))*select(4.,1.,stage==0);let error=matchingError(uv,candidate,stepSize);\n  if(error<best){second=best;best=error;offset=candidate;}else{second=min(second,error);}}}}\n let coarse=offset;\n // Refine only a winning coarse vector (at most 40 px).\n if(any(abs(coarse)>vec2f(2))){for(var y=-2;y<=2;y++){for(var x=-2;x<=2;x++){\n  let candidate=coarse+vec2f(f32(x),f32(y));\n  if(all(abs(candidate)<=vec2f(2))||all(abs(glslMod(candidate,4.))<vec2f(.001))){continue;}\n  let error=matchingError(uv,candidate,stepSize);\n  if(error<best){second=best;best=error;offset=candidate;}else{second=min(second,error);}}}}\n let coarseConfidence=smoothstep(.0002,.004,second-best);\n // Fine refinement at the motion-field resolution, with the real size ratio (odd sizes are not exactly 4:1).\n let fullSize=sizeOf(t3);var center=offset*fullSize/vec2f(sourceSize());var fine=center;\n var fineBest=10.;var fineSecond=10.;\n for(var y=-2;y<=2;y++){for(var x=-2;x<=2;x++){let candidate=center+vec2f(f32(x),f32(y));let error=fineError(uv,candidate);\n  if(error<fineBest){fineSecond=fineBest;fineBest=error;fine=candidate;}else{fineSecond=min(fineSecond,error);}}}\n let confidence=(1.-smoothstep(.008,.045,fineBest))*max(coarseConfidence,smoothstep(.0002,.004,fineSecond-fineBest));\n center=fine;\n for(var y=-1;y<=1;y++){for(var x=-1;x<=1;x++){if(x==0&&y==0){continue;}\n  let candidate=center+vec2f(f32(x),f32(y))*.5;let error=fineError(uv,candidate);if(error<fineBest){fineBest=error;fine=candidate;}}}\n // Exact half-pixel encoding in RGBA8, including zero (128).\n return vec4f((clamp(round(fine*2.),vec2f(-128),vec2f(127))+128.)/255.,confidence,1.);}\n", "multi": "// Extra textures of the temporal passes (audit 10.2.4: cut, motion, temporal), after common.wgsl: bindings 3-6 of\n// the renderer's 'multi' layout. Same GL frame as common.wgsl: rows flipped only to read a texel.\n@group(0) @binding(3) var t1:texture_2d<f32>;\n@group(0) @binding(4) var t2:texture_2d<f32>;\n@group(0) @binding(5) var t3:texture_2d<f32>;\n@group(0) @binding(6) var t4:texture_2d<f32>;\n\n// Size in texels of t.\nfn sizeOf(t:texture_2d<f32>)->vec2f{return vec2f(textureDimensions(t));}\n// texture() of t in the GL frame (v from the bottom): bilinear, clamped to the edge.\nfn sampleTexGL(t:texture_2d<f32>,uv:vec2f)->vec4f{return textureSampleLevel(t,linearSampler,vec2f(uv.x,1.-uv.y),0.);}\n// texture() of t with GL_NEAREST in the GL frame: the texel floor(uv * size), clamped, row flipped to read it.\nfn nearestTexGL(t:texture_2d<f32>,uv:vec2f)->vec4f{let s=vec2i(textureDimensions(t));let p=clamp(vec2i(floor(uv*vec2f(s))),vec2i(0),s-1);return textureLoad(t,vec2i(p.x,s.y-1-p.y),0);}\n", "rcas": "// WGSL port of src/shaders/rcas.glsl (FSR 1 RCAS, denoise on, with the local halo limiter), GL frame.\n//\n// FidelityFX Super Resolution Sample\n//\n// Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.\n// Permission is hereby granted, free of charge, to any person obtaining a copy\n// of this software and associated documentation files(the \"Software\"), to deal\n// in the Software without restriction, including without limitation the rights\n// to use, copy, modify, merge, publish, distribute, sublicense, and / or sell\n// copies of the Software, and to permit persons to whom the Software is\n// furnished to do so, subject to the following conditions :\n// The above copyright notice and this permission notice shall be included in\n// all copies or substantial portions of the Software.\n// THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\n// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\n// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.IN NO EVENT SHALL THE\n// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\n// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\n// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN\n// THE SOFTWARE.\nstruct Params {outputSize:vec2f, rcasStrength:f32, haloMargin:f32, noiseFloor:f32, contrast:f32, saturation:f32, shadows:f32,\n deband:f32, diag:f32, lumaSharpen:f32, pad:f32};\n@group(0) @binding(0) var<uniform> u:Params;\n// FSR RCAS luma times 2: 0.5 R + G + 0.5 B.\nfn luma2(c:vec3f)->f32{return c.b*.5+c.r*.5+c.g;}\n// Outputs RCAS-sharpened color (denoised, halo-limited) at outputSize, then saturation, contrast, finishColor.\n@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{\n let fc=fragGL(position,u.outputSize.y);let uv=fc/u.outputSize;let stepSize=1./vec2f(sourceSize());\n let e=sampleGL(uv).rgb;var c=e;\n if(u.rcasStrength>0.){\n  let b=sampleGL(uv+vec2f(0,-1)*stepSize).rgb;let d=sampleGL(uv+vec2f(-1,0)*stepSize).rgb;\n  let f=sampleGL(uv+vec2f(1,0)*stepSize).rgb;let h=sampleGL(uv+vec2f(0,1)*stepSize).rgb;\n  let bl=luma2(b);let dl=luma2(d);let el=luma2(e);let fl=luma2(f);let hl=luma2(h);\n  let range=max(max(max(bl,dl),max(fl,hl)),el)-min(min(min(bl,dl),min(fl,hl)),el);\n  let noise=1.-.5*clamp(abs(.25*(bl+dl+fl+hl)-el)/max(range,1e-6),0.,1.);\n  let mn=min(min(b,d),min(f,h));let mx=max(max(b,d),max(f,h));\n  let hitMin=min(mn,e)/max(4.*mx,vec3f(1e-6));\n  let hitMax=(1.-max(mx,e))/min(4.*mn-4.,vec3f(-1e-6));\n  let lobes=max(-hitMin,hitMax);\n  let lobe=max(-.1875,min(max(max(lobes.r,lobes.g),lobes.b),0.))*u.rcasStrength*noise;\n  c=(lobe*(b+d+f+h)+e)/(4.*lobe+1.);\n  let lo=min(mn,e);let hi=max(mx,e);\n  let detail=smoothstep(u.noiseFloor,u.noiseFloor+4./255.,max(max(hi.r-lo.r,hi.g-lo.g),hi.b-lo.b));\n  c=clamp(mix(e,c,detail),lo-u.haloMargin,hi+u.haloMargin);\n  if(u.lumaSharpen>.5){c=clamp(e+vec3f(dot(c-e,vec3f(.2126,.7152,.0722))),vec3f(0),vec3f(1));}\n }\n let l=dot(c,vec3f(.299,.587,.114));c=mix(vec3f(l),c,u.saturation);c=u.contrast*(c-.5)+.5;\n return vec4f(finishColor(c,fc,u.shadows,u.deband,u.diag>.5),1);}\n", "sgsr": "// Snapdragon Game Super Resolution 1 (SGSR 1), adapted from\n// https://github.com/SnapdragonStudios/snapdragon-gsr sgsr/v1/include/glsl/sgsr1_shader_mobile.frag\n//\n// Copyright (c) 2025, Qualcomm Innovation Center, Inc. All rights reserved.\n// (LICENSE file of the repository: Copyright (c) 2023, Qualcomm Innovation Center, Inc. All rights reserved.)\n// SPDX-License-Identifier: BSD-3-Clause\n//\n// Redistribution and use in source and binary forms, with or without\n// modification, are permitted provided that the following conditions are met:\n//\n// 1. Redistributions of source code must retain the above copyright notice,\n//    this list of conditions and the following disclaimer.\n//\n// 2. Redistributions in binary form must reproduce the above copyright notice,\n//    this list of conditions and the following disclaimer in the documentation\n//    and/or other materials provided with the distribution.\n//\n// 3. Neither the name of the copyright holder nor the names of its contributors\n//    may be used to endorse or promote products derived from this software\n//    without specific prior written permission.\n//\n// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS \"AS IS\"\n// AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE\n// IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE\n// ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE\n// LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR\n// CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF\n// SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS\n// INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN\n// CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)\n// ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE\n// POSSIBILITY OF SUCH DAMAGE.\n//\n// Changes: as in src/shaders/sgsr.glsl (Rec.709 luma by texel loads, threshold and sharpness as uniforms,\n// zero-sum guard, finishing of the sharpening pass), ported to WGSL in the GL frame (common.wgsl).\nstruct Params {outputSize:vec2f, sharp:f32, threshold:f32, brightness:f32, contrast:f32, saturation:f32, shadows:f32,\n deband:f32, diag:f32, pad0:f32, pad1:f32};\n@group(0) @binding(0) var<uniform> u:Params;\n// Rec.709 luma of source texel p (GL frame), in place of upstream SGSR's green-channel gather.\nfn L(p:vec2i)->f32{return dot(fetchGL(p).rgb,vec3f(.2126,.7152,.0722));}\n// Polynomial Lanczos-2 approximation for a squared distance x (SGSR fastLanczos2).\nfn fastLanczos2(x:f32)->f32{var wA=x-4.;let wB=x*wA-wA;wA*=wA;return wB*wA;}\n// Lanczos weight of one luma tap at (dx,dy), reduced by its deviation; returns (weight, weight*luma).\nfn weightY(dx:f32,dy:f32,c:f32,dev:f32)->vec2f{let x=(dx*dx+dy*dy)*.55+clamp(abs(c)*dev,0.,1.);let w=fastLanczos2(x);return vec2f(w,w*c);}\n// Outputs SGSR 1 upscaled color: luma edge sharpening when the vote passes threshold, then the finishing.\n@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{\n let fc=fragGL(position,u.outputSize.y);let size=vec2f(sourceSize());let uv=fc/u.outputSize;\n var color=sampleGL(uv).rgb;let cy=dot(color,vec3f(.2126,.7152,.0722));\n let img=uv*size+vec2f(-.5,.5);let ip=floor(img);let pl=img-ip;let P=vec2i(ip);\n var left=vec4f(0);left.y=L(P);left.z=L(P+vec2i(0,-1));\n let vote=abs(left.z-left.y)+abs(cy-left.y)+abs(cy-left.z);\n if(vote>u.threshold){\n  left.x=L(P+vec2i(-1,0));left.w=L(P+vec2i(-1,-1));\n  var right=vec4f(L(P+vec2i(1,0)),L(P+vec2i(2,0)),L(P+vec2i(2,-1)),L(P+vec2i(1,-1)));\n  var ud=vec4f(L(P+vec2i(0,-2)),L(P+vec2i(1,-2)),L(P+vec2i(1,1)),L(P+vec2i(0,1)));\n  let mean=(left.y+left.z+right.x+right.w)*.25;left-=vec4f(mean);right-=vec4f(mean);ud-=vec4f(mean);let cw=cy-mean;\n  let a=abs(left)+abs(right)+abs(ud);let dev=2.181818/max(a.x+a.y+a.z+a.w,1e-4);\n  var s=weightY(pl.x,pl.y+1.,ud.x,dev)+weightY(pl.x-1.,pl.y+1.,ud.y,dev)+weightY(pl.x-1.,pl.y-2.,ud.z,dev)+weightY(pl.x,pl.y-2.,ud.w,dev);\n  s+=weightY(pl.x+1.,pl.y-1.,left.x,dev)+weightY(pl.x,pl.y-1.,left.y,dev)+weightY(pl.x,pl.y,left.z,dev)+weightY(pl.x+1.,pl.y,left.w,dev);\n  s+=weightY(pl.x-1.,pl.y-1.,right.x,dev)+weightY(pl.x-2.,pl.y-1.,right.y,dev)+weightY(pl.x-2.,pl.y,right.z,dev)+weightY(pl.x-1.,pl.y,right.w,dev);\n  var fy=s.y/select(1e-5,s.x,abs(s.x)>1e-5);let mx=max(max(left.y,left.z),max(right.x,right.w));let mn=min(min(left.y,left.z),min(right.x,right.w));\n  fy=clamp(u.sharp*fy,mn,mx);let dy=clamp(fy-cw,-23./255.,23./255.);color=clamp(color+dy,vec3f(0),vec3f(1));\n }\n // Same order as the sharpening pass it replaces (casFiltered): saturation, contrast, brightness, finish.\n color=mix(vec3f(dot(color,vec3f(.299,.587,.114))),color,u.saturation);color=u.contrast*(color-.5)+.5;color=u.brightness*color;\n return vec4f(finishColor(color,fc,u.shadows,u.deband,u.diag>.5),1);}\n", "spatial-cs": "// Compute entry of the spatial pass (spatial.wgsl), Spec 4 task 5. The decoded frame, imported without a\n// copy as a texture_external, is read once per 32x32 block plus an 8-texel margin (the farthest deband tap)\n// into workgroup memory, packed as RGBA8 (the bytes the copy pass would store), and every filter tap reads\n// from there. The YUV to RGB conversion is fused into the spatial pass: no input texture is written and\n// read back. Each of the 16x16 invocations loads 9 texels and filters 4 pixels.\n// The renderer replaces OUT_FORMAT with the target format (rgba8unorm, or rgba16float in Qualidade).\n@group(0) @binding(3) var outTex:texture_storage_2d<OUT_FORMAT,write>;\nconst BLOCK=32;\nconst MARGIN=8;\nconst SIDE=48;\nvar<workgroup> tile:array<u32,2304>;\nvar<private> origin:vec2i;// GL-frame texel of tile[0]\n// Unpacked RGB of GL-frame texel q from the workgroup tile, clamped to the tile.\nfn cell(q:vec2i)->vec3f{let t=clamp(q-origin,vec2i(0),vec2i(SIDE-1));return unpack4x8unorm(tile[t.y*SIDE+t.x]).rgb;}\n// texelFetch in the GL frame: the tile cells were loaded clamped to the frame edge.\nfn at(p:vec2f)->vec3f{return cell(vec2i(p));}\n// Bilinear texture() in the GL frame, clamped to the edge like the sampler.\nfn tex(uv:vec2f)->vec3f{\n let mx=sourceSize()-1;let x=uv*vec2f(sourceSize())-.5;let i=floor(x);let f=x-i;\n let q0=clamp(vec2i(i),vec2i(0),mx);let q1=clamp(vec2i(i)+1,vec2i(0),mx);\n return mix(mix(cell(q0),cell(vec2i(q1.x,q0.y)),f.x),mix(cell(vec2i(q0.x,q1.y)),cell(q1),f.x),f.y);}\n// Loads the 48x48 tile of the imported frame, then stores the spatial-filtered color of 4 pixels per invocation.\n@compute @workgroup_size(16,16) fn cs(@builtin(workgroup_id) wg:vec3u,@builtin(local_invocation_index) li:u32,@builtin(local_invocation_id) lid:vec3u){\n let s=sourceSize();origin=vec2i(wg.xy)*BLOCK-MARGIN;\n for(var k=li;k<u32(SIDE*SIDE);k+=256u){\n  let q=clamp(origin+vec2i(i32(k)%SIDE,i32(k)/SIDE),vec2i(0),s-1);\n  tile[k]=pack4x8unorm(vec4f(LOAD(vec2i(q.x,s.y-1-q.y)).rgb,1));}\n workgroupBarrier();\n let size=vec2f(s);\n for(var j=0;j<2;j++){for(var i=0;i<2;i++){\n  let g=vec2i(wg.xy)*BLOCK+vec2i(lid.xy)+vec2i(i,j)*16;\n  if(all(g<s)){textureStore(outTex,vec2i(g.x,s.y-1-g.y),spatial(vec2f(g)+.5,size));}}}\n}\n", "spatial-fs": "// Fragment entry of the spatial pass (spatial.wgsl): reads the source texture in the GL frame.\nfn at(p:vec2f)->vec3f{return fetchGL(vec2i(p)).rgb;}\n// Bilinear sample of the source at uv in the GL frame.\nfn tex(uv:vec2f)->vec3f{return sampleGL(uv).rgb;}\n// Outputs the spatial-filtered source color of this pixel (GL frame).\n@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{\n let size=vec2f(sourceSize());return spatial(fragGL(position,size.y),size);}\n", "spatial": "// WGSL port of src/shaders/spatial.glsl (Spec 4, docs/spec4-webgpu.md). Same math, line for line.\n//\n// Coordinates in the GL frame and source bindings: see common.wgsl, prepended by the renderer.\n// The SPATIAL_* switches of the GLSL variants are pipeline-overridable constants, filled from\n// BxRestoration.spatialProfile, the same function that builds the WebGL2 variants. FIXED=false is the\n// generic pipeline (taps, quantize and selective from the uniforms), drawn while a variant compiles.\nstruct Strengths {cleanup:f32, deband:f32, chroma:f32, detail:f32, antialias:f32, taps:f32, quantize:f32, selective:f32};\n@group(0) @binding(0) var<uniform> u:Strengths;\noverride FIXED:bool=false;\noverride CLEANUP:bool=true;\noverride DEBAND:bool=true;\noverride CHROMA:bool=true;\noverride DETAIL:bool=true;\noverride ANTIALIAS:bool=true;\noverride TAPS:f32=4.0;\noverride QUANTIZE:bool=true;\noverride SELECTIVE:bool=true;\n\n// Largest absolute channel of c: the step measure of the selective (per-channel) mode.\nfn peak(c:vec3f)->f32{return max(max(abs(c.r),abs(c.g)),abs(c.b));}\n// Rec.709 luma of c.\nfn lum(c:vec3f)->f32{return dot(c,vec3f(.2126,.7152,.0722));}\n\n// The filters for the pixel at gl_FragCoord fc of a size-texel frame. at(p) (texelFetch) and tex(uv)\n// (bilinear texture()) come from the entry point appended after this file: spatial-fs.wgsl reads the\n// source texture, spatial-cs.wgsl a workgroup tile of the imported frame.\nfn spatial(fc:vec2f,size:vec2f)->vec4f{\n let taps=select(u.taps,TAPS,FIXED);let quantize=select(u.quantize>.5,QUANTIZE,FIXED);let selective=select(u.selective>.5,SELECTIVE,FIXED);\n let p=fc-.5;let c=at(p);var result=c;\n let west=at(p-vec2f(1,0));let east=at(p+vec2f(1,0));\n let south=at(p-vec2f(0,1));let north=at(p+vec2f(0,1));\n let reversal=sqrt(max(0.,max(-lum(c-west)*lum(east-c),-lum(c-south)*lum(north-c))));\n var textureMask=smoothstep(.003,.015,reversal);\n if(selective){\n  let rx=max(-(c-west)*(east-c),-(c-south)*(north-c));\n  textureMask=max(textureMask,smoothstep(.003,.015,sqrt(max(0.,max(max(rx.r,rx.g),rx.b)))));\n }\n if(CLEANUP&&u.cleanup>0.){for(var axis=0;axis<2;axis++){\n  let d=select(vec2f(0,1),vec2f(1,0),axis==0);\n  let l=select(south,west,axis==0);let ll=at(p-2.*d);let r=select(north,east,axis==0);let rr=at(p+2.*d);\n  let left=select(abs(lum(c-l)),peak(c-l),selective);let right=select(abs(lum(r-c)),peak(r-c),selective);\n  let outerL=select(abs(lum(l-ll)),peak(l-ll),selective);let outerR=select(abs(lum(rr-r)),peak(rr-r),selective);\n  let jump=max(left,right);let side=min(left,right);\n  let smoothSides=1.-smoothstep(.003,.025,max(max(outerL,outerR),side));\n  let smallStep=smoothstep(.003,.012,jump)*(1.-smoothstep(.04,.10,jump));\n  let confidence=select(1.,1.-smoothstep(.2,.7,max(max(outerL,outerR),side)/max(jump,1e-5)),selective);\n  let across=select(r,l,left>right);\n  result=mix(result,(c+across)*.5,u.cleanup*confidence*smoothSides*smallStep*.8*(1.-textureMask));\n }}\n if(DEBAND&&u.deband>0.){\n  var avg=vec3f(0);var diff=0.;var weightSum=0.;\n  let radius=mix(2.,8.,u.deband);\n  for(var i=0;i<4;i++){\n   if(f32(i)>=taps){break;}\n   var d=vec2f(-.5,1);if(i==0){d=vec2f(1,.5);}else if(i==1){d=vec2f(-1,-.5);}else if(i==2){d=vec2f(.5,-1);}\n   // trunc: opposite taps stay exactly opposite (audit C12), as spatial.glsl.\n   let n=at(p+trunc(d*radius));\n   let weight=select(1.,1.-smoothstep(.006,.012+u.deband*.04,peak(n-c)),selective);\n   avg+=n*weight;weightSum+=weight;\n   diff=max(diff,max(max(abs(n.r-c.r),abs(n.g-c.g)),abs(n.b-c.b)));\n  }\n  avg=select(c,avg/weightSum,weightSum>0.);\n  let flatRegion=1.-smoothstep(.006,.012+u.deband*.04,diff);\n  result=mix(result,avg,u.deband*flatRegion*.8*(1.-textureMask));\n }\n if(CHROMA&&u.chroma>0.){\n  let g=vec2f(lum(east)-lum(west),lum(north)-lum(south));\n  let gLen=length(g);\n  if(gLen>4./255.){\n   let uv=(p+.5)/size;let d=g/gLen*2./size;\n   let A=tex(uv-d);let B=tex(uv+d);\n   let yA=lum(A);let yB=lum(B);let Y=lum(result);let span=yB-yA;\n   let s=clamp((Y-yA)/select(1e-4,span,abs(span)>1e-4),0.,1.);\n   let cA=vec2f(A.b,A.r)-yA;let cB=vec2f(B.b,B.r)-yB;let cur=vec2f(result.b,result.r)-Y;let pred=mix(cA,cB,s);\n   let inside=step(min(cA,cB)-2./255.,cur)*step(cur,max(cA,cB)+2./255.);\n   let weight=u.chroma*smoothstep(4./255.,12./255.,abs(span))*inside;\n   let cb_cr=mix(cur,pred,weight);\n   let Bc=cb_cr.x+Y;let Rc=cb_cr.y+Y;\n   result=vec3f(Rc,(Y-.2126*Rc-.0722*Bc)/.7152,Bc);\n  }\n }\n if(DETAIL&&u.detail>0.){\n  let w=array<vec3f,8>(at(p+vec2f(-1,-1)),at(p+vec2f(1,-1)),at(p+vec2f(-1,1)),at(p+vec2f(1,1)),at(p+vec2f(2,0)),at(p-vec2f(2,0)),at(p+vec2f(0,2)),at(p-vec2f(0,2)));\n  var lo=min(min(lum(c),min(lum(west),lum(east))),min(lum(south),lum(north)));var hi=max(max(lum(c),max(lum(west),lum(east))),max(lum(south),lum(north)));\n  for(var i=0;i<4;i++){let l=lum(w[i]);lo=min(lo,l);hi=max(hi,l);}\n  let untouched=1.-smoothstep(.5/255.,2./255.,peak(result-c));\n  let L=lum(result);let range=hi-lo;var wLo=lo;var wHi=hi;\n  for(var i=4;i<8;i++){let l=lum(w[i]);wLo=min(wLo,l);wHi=max(wHi,l);}\n  var fine=lum(c)-.25*(lum(west)+lum(east)+lum(south)+lum(north));\n  let uv=(p+.5)/size;var ring=0.;\n  for(var i=0;i<8;i++){\n   var d=vec2f(-2.5,2.5);\n   if(i==0){d=vec2f(3.5,.5);}else if(i==1){d=vec2f(-3.5,-.5);}else if(i==2){d=vec2f(.5,-3.5);}else if(i==3){d=vec2f(-.5,3.5);}\n   else if(i==4){d=vec2f(2.5);}else if(i==5){d=vec2f(-2.5);}else if(i==6){d=vec2f(2.5,-2.5);}\n   let l=lum(tex(uv+d/size));ring+=l;wLo=min(wLo,l);wHi=max(wHi,l);\n  }\n  var clarity=lum(c)-ring/8.;\n  let t=1.5/255.+.06*range+.04*(wHi-wLo);\n  fine=sign(fine)*max(abs(fine)-t,0.);clarity=sign(clarity)*max(abs(clarity)-t,0.);\n  let dL=u.detail*untouched*(1.2*fine+.8*clarity*(1.-smoothstep(.15,.4,wHi-wLo)));\n  let margin=u.detail*2./255.;\n  result+=clamp(L+dL,min(L,lo-margin),max(L,hi+margin))-L;\n }\n if(ANTIALIAS&&u.antialias>0.){\n  let nw=lum(at(p+vec2f(-1,1)));let ne=lum(at(p+vec2f(1,1)));let sw=lum(at(p+vec2f(-1,-1)));let se=lum(at(p+vec2f(1,-1)));\n  let mid=lum(c);let lo=min(mid,min(min(nw,ne),min(sw,se)));let hi=max(mid,max(max(nw,ne),max(sw,se)));\n  // Edge tangent, as spatial.glsl (same GL frame: see common.wgsl).\n  let dir=vec2f(-(nw+ne-sw-se),ne+se-nw-sw);\n  let major=max(abs(dir.x),abs(dir.y));\n  let weight=u.antialias*smoothstep(.04,.15,hi-lo)*smoothstep(.05,.35,min(abs(dir.x),abs(dir.y))/max(major,1e-5));\n  if(weight>0.){\n   let uv=(p+.5)/size;let d=dir/max(major,1e-5)/size*.5;\n   let smoothColor=(tex(uv-d)+tex(uv+d))*.5;\n   let sl=lum(smoothColor);\n   // Audit C03: delta bounded on the result's luma by the source neighborhood, as spatial.glsl.\n   if(sl>=lo&&sl<=hi){let delta=(smoothColor-c)*weight;let L=lum(result);let dl=lum(delta);let bound=clamp(L+dl,min(L,lo),max(L,hi));\n    result+=select(delta,delta*((bound-L)/dl),abs(dl)>1e-5);}\n  }\n }\n if(quantize&&DEBAND&&u.deband>0.){result+=(fract(52.9829189*fract(dot(fc,vec2f(.06711056,.00583715))))-.5)/255.;}\n return vec4f(clamp(result,vec3f(0),vec3f(1)),1.);\n}\n", "temporal": "// WGSL port of src/shaders/temporal.glsl, GL frame: source = this frame, t1 = the history, t2 = the motion field\n// (read with GL_NEAREST, as WebGL2 sets on that target).\nstruct Params {temporal:f32, pad0:f32, pad1:f32, pad2:f32};\n@group(0) @binding(0) var<uniform> u:Params;\n// Outputs the source blended with the motion-compensated history, clamped to the 3x3 neighborhood.\n@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{\n let size=vec2f(sourceSize());let uv=fragGL(position,size.y)/size;\n let c=sampleGL(uv).rgb;var lo=c;var hi=c;\n for(var y=-1;y<=1;y++){for(var x=-1;x<=1;x++){let n=sampleGL(uv+vec2f(f32(x),f32(y))/size).rgb;lo=min(lo,n);hi=max(hi,n);}}\n let field=nearestTexGL(t2,uv).rgb;\n let offset=(round(field.xy*255.)-128.)*.5;let prevUV=uv+offset/size;\n var old=sampleTexGL(t1,prevUV).rgb;\n let disagreement=max(max(abs(old.r-c.r),abs(old.g-c.g)),abs(old.b-c.b));\n var confidence=field.z*(1.-smoothstep(.02,.08,disagreement));\n if(any(prevUV<vec2f(0))||any(prevUV>vec2f(1))){confidence=0.;}\n // Neighborhood clamp: old edges do not become trails or invented textures.\n old=clamp(old,lo-vec3f(.004),hi+vec3f(.004));\n return vec4f(mix(c,old,u.temporal*confidence*.35),1.);}\n"};
globalThis.BxI18nStrings={"(pela taxa de bits)": {"en": "(from bitrate)", "es": "(por la tasa de bits)"}, "0 (captura direta)": {"en": "0 (direct capture)", "es": "0 (captura directa)"}, "0 desliga. 2–3 é o ponto medido; acima de 4 aumenta a cintilação em movimento.": {"en": "0 turns it off. 2–3 is the measured sweet spot; above 4 flicker in motion increases.", "es": "0 la desactiva. 2–3 es el punto medido; por encima de 4 aumenta el parpadeo en movimiento."}, "20 limpo": {"en": "20 clean", "es": "20 limpio"}, "36 forte": {"en": "36 heavy", "es": "36 fuerte"}, "60 ou 120 Hz são múltiplos de 30/60 FPS e evitam tremulação; 90 Hz desalinha o ritmo.": {"en": "60 or 120 Hz are multiples of 30/60 FPS and avoid judder; 90 Hz misaligns pacing.", "es": "60 o 120 Hz son múltiplos de 30/60 FPS y evitan temblores; 90 Hz desalinea el ritmo."}, "A Equilibrada espera menos.": {"en": "Balanced waits less.", "es": "La Equilibrada espera menos."}, "A Fluidez está compensando a rede.": {"en": "Smoothness is compensating for the network.", "es": "La Fluidez está compensando la red."}, "A Fluidez está descartando quadros ({0}/min): eles chegam juntos demais.": {"en": "Smoothness is dropping frames ({0}/min): they arrive too close together.", "es": "La Fluidez está descartando cuadros ({0}/min): llegan demasiado juntos."}, "A GPU não aceitou o quadro direto: usando o vídeo": {"en": "The GPU rejected the direct frame: using the video", "es": "La GPU no aceptó el cuadro directo: usando el video"}, "A captura direta parou de entregar quadros: usando o vídeo": {"en": "Direct capture stopped delivering frames: using the video", "es": "La captura directa dejó de entregar cuadros: usando el video"}, "A rede está oscilando. A Fluidez Equilibrada corrige.": {"en": "The network is fluctuating. Balanced Smoothness fixes it.", "es": "La red está oscilando. La Fluidez Equilibrada lo corrige."}, "A rede precisa de EXT_color_buffer_float; deixe Reconstrução neural em 0 neste aparelho.": {"en": "The network needs EXT_color_buffer_float; keep Neural reconstruction at 0 on this device.", "es": "La red necesita EXT_color_buffer_float; deja Reconstrucción neuronal en 0 en este dispositivo."}, "AGUARDANDO": {"en": "WAITING", "es": "ESPERANDO"}, "Acima do limite (p95) {0}": {"en": "Above the limit (p95) it {0}", "es": "Por encima del límite (p95) {0}"}, "Adaptar à compressão": {"en": "Adapt to compression", "es": "Adaptar a la compresión"}, "Aguardando o QP do stream…": {"en": "Waiting for the stream QP…", "es": "Esperando el QP del stream…"}, "Ajusta limpeza, degradês e detalhe à compressão (QP) do stream, devagar, sem pulsar.": {"en": "Adjusts cleanup, gradients and detail to the stream's compression (QP), slowly, without pulsing.", "es": "Ajusta limpieza, degradados y detalle a la compresión (QP) del stream, despacio, sin pulsar."}, "Ajuste fino": {"en": "Fine tuning", "es": "Ajuste fino"}, "Aliviar GPU acima de": {"en": "Ease GPU above", "es": "Aliviar GPU por encima de"}, "Antialiasing": {"en": "Antialiasing", "es": "Antialiasing"}, "Antialiasing desligado para preservar fluidez": {"en": "Antialiasing turned off to preserve smoothness", "es": "Antialiasing desactivado para preservar la fluidez"}, "Antialiasing pedido, mas desligado pela redução automática de GPU.": {"en": "Antialiasing requested, but turned off by the automatic GPU reduction.", "es": "Antialiasing solicitado, pero desactivado por la reducción automática de GPU."}, "Aplicado ao abrir o próximo jogo.": {"en": "Applied when the next game opens.", "es": "Se aplica al abrir el próximo juego."}, "Ativo nesta sessão": {"en": "Active this session", "es": "Activo en esta sesión"}, "Ativo: {0}": {"en": "Active: {0}", "es": "Activo: {0}"}, "Atraso est.": {"en": "Est. delay", "es": "Retraso est."}, "Atraso estimado do vídeo": {"en": "Estimated video delay", "es": "Retraso estimado del vídeo"}, "Atual: FSR 1 EASU amplia e o Método aplica a nitidez.": {"en": "Current: FSR 1 EASU upscales and Method applies sharpening.", "es": "Actual: FSR 1 EASU amplía y el Método aplica la nitidez."}, "Baixa latência (desynchronized)": {"en": "Low latency (desynchronized)", "es": "Baja latencia (desynchronized)"}, "Better xCloud › Stream: Bitrate máximo → Ilimitado.": {"en": "Better xCloud › Stream: Maximum bitrate → Unlimited.", "es": "Better xCloud › Stream: Bitrate máximo → Ilimitado."}, "Better xCloud › Stream: escolha 1080p.": {"en": "Better xCloud › Stream: choose 1080p.", "es": "Better xCloud › Stream: elige 1080p."}, "Bitrate baixo": {"en": "Low bitrate", "es": "Bitrate bajo"}, "Bitrate máximo limitado a {0} Mb/s no Better xCloud: use Ilimitado.": {"en": "Max bitrate capped at {0} Mb/s in Better xCloud: use Unlimited.", "es": "Bitrate máximo limitado a {0} Mb/s en Better xCloud: usa Ilimitado."}, "Buffer": {"en": "Buffer", "es": "Búfer"}, "Buffer: {0} · medido": {"en": "Buffer: {0} · measured", "es": "Búfer: {0} · medido"}, "CHEGADA": {"en": "ARRIVAL", "es": "LLEGADA"}, "Canto": {"en": "Corner", "es": "Esquina"}, "Canvas sem contexto WebGPU": {"en": "Canvas has no WebGPU context", "es": "Canvas sin contexto WebGPU"}, "Captura de quadros": {"en": "Frame capture", "es": "Captura de cuadros"}, "Captura direta indisponível neste navegador": {"en": "Direct capture unavailable in this browser", "es": "Captura directa no disponible en este navegador"}, "Captura direta · {0} quadros": {"en": "Direct capture · {0} frames", "es": "Captura directa · {0} cuadros"}, "Captura direta: aguardando o vídeo": {"en": "Direct capture: waiting for video", "es": "Captura directa: esperando el vídeo"}, "Captura direta: recebe os quadros do decodificador sem passar pelo elemento de vídeo, que mostra no máximo um quadro por atualização da tela.": {"en": "Direct capture: gets frames from the decoder without going through the video element, which shows at most one frame per screen refresh.", "es": "Captura directa: recibe los cuadros del decodificador sin pasar por el elemento de vídeo, que muestra como máximo un cuadro por actualización de pantalla."}, "Captura pelo vídeo": {"en": "Capture via video", "es": "Captura por el vídeo"}, "Chegada irregular mesmo com a Fluidez: mais buffer ajuda.": {"en": "Uneven arrival even with Smoothness: more buffer helps.", "es": "Llegada irregular incluso con la Fluidez: más búfer ayuda."}, "Clássica": {"en": "Classic", "es": "Clásica"}, "Colore a imagem para confirmar que o tratamento está rodando. Não é salvo.": {"en": "Tints the image to confirm the treatment is running. Not saved.", "es": "Colorea la imagen para confirmar que el tratamiento está activo. No se guarda."}, "Colorir imagem": {"en": "Tint image", "es": "Colorear imagen"}, "Com SGSR, define a força dele (2 → 1,0).": {"en": "With SGSR, sets its strength (2 → 1.0).", "es": "Con SGSR, define su fuerza (2 → 1,0)."}, "Com o jogo aberto, compare ao vivo à esquerda do menu.": {"en": "With the game open, compare live to the left of the menu.", "es": "Con el juego abierto, compara en vivo a la izquierda del menú."}, "Como funciona": {"en": "How it works", "es": "Cómo funciona"}, "Compacto": {"en": "Compact", "es": "Compacto"}, "Comparando": {"en": "Comparing", "es": "Comparando"}, "Comparando: {0}": {"en": "Comparing: {0}", "es": "Comparando: {0}"}, "Comparação": {"en": "Comparison", "es": "Comparación"}, "Completo": {"en": "Full", "es": "Completo"}, "Compressão": {"en": "Compression", "es": "Compresión"}, "Configuração": {"en": "Settings", "es": "Configuración"}, "Configuração copiada": {"en": "Settings copied", "es": "Configuración copiada"}, "Confira se a TV está em 60 Hz.": {"en": "Check that the TV is at 60 Hz.", "es": "Comprueba que la TV esté a 60 Hz."}, "Confirmar restauração": {"en": "Confirm reset", "es": "Confirmar restablecimiento"}, "Console": {"en": "Console", "es": "Consola"}, "Contexto GPU perdido; aguardando restauração": {"en": "GPU context lost; waiting for restore", "es": "Contexto de GPU perdido; esperando restauración"}, "Copiar configuração": {"en": "Copy settings", "es": "Copiar configuración"}, "Copie o texto abaixo": {"en": "Copy the text below", "es": "Copia el texto de abajo"}, "Cor nas bordas": {"en": "Edge color", "es": "Color en bordes"}, "Corrige cor borrada nas bordas (vídeo 4:2:0).": {"en": "Fixes blurred color at edges (4:2:0 video).", "es": "Corrige el color borroso en los bordes (vídeo 4:2:0)."}, "Corta etapas cedo; prioriza a fluidez.": {"en": "Cuts stages early; favors smoothness.", "es": "Corta etapas pronto; prioriza la fluidez."}, "Cortada": {"en": "Cut", "es": "Cortada"}, "Cortado": {"en": "Cut", "es": "Cortado"}, "DECOD CPU": {"en": "CPU DECODE", "es": "DECOD CPU"}, "DESC/MIN": {"en": "DROP/MIN", "es": "DESC/MIN"}, "DIAG": {"en": "DIAG", "es": "DIAG"}, "DIAGNÓSTICO": {"en": "DIAGNOSTIC", "es": "DIAGNÓSTICO"}, "Declara Tizen (TV), como o 1080p (HQ) do Better xCloud. Não medido neste site.": {"en": "Tells the server Tizen (TV), like Better xCloud's 1080p (HQ). Not measured on this site.", "es": "Declara Tizen (TV), como el 1080p (HQ) de Better xCloud. No medido en este sitio."}, "Declara Windows e tela 1920×1080 ao servidor, como o Better xCloud: 1080p H.264 Main. Mais decodificação e latência no celular.": {"en": "Tells the server Windows and a 1920×1080 screen, like Better xCloud: 1080p H.264 Main. More decoding and latency on phones.", "es": "Declara Windows y pantalla 1920×1080 al servidor, como Better xCloud: 1080p H.264 Main. Más decodificación y latencia en el móvil."}, "Decodificador (1 s):": {"en": "Decoder (1 s):", "es": "Decodificador (1 s):"}, "Decodificação": {"en": "Decoding", "es": "Decodificación"}, "Decodificação por software (CPU).": {"en": "Software decoding (CPU).", "es": "Decodificación por software (CPU)."}, "Degradês": {"en": "Gradients", "es": "Degradados"}, "Degradês reduzidos para preservar fluidez": {"en": "Gradients reduced to preserve smoothness", "es": "Degradados reducidos para preservar la fluidez"}, "Desempenho e rede": {"en": "Performance and network", "es": "Rendimiento y red"}, "Desl.": {"en": "Off", "es": "Desact."}, "Desliga na próxima sessão (reabra o jogo ou recarregue).": {"en": "Turns off next session (reopen the game or reload).", "es": "Se desactiva en la próxima sesión (reabre el juego o recarga)."}, "Desligada": {"en": "Off", "es": "Desactivada"}, "Desligado": {"en": "Off", "es": "Desactivado"}, "Desligado: usa os valores do Ajuste fino.": {"en": "Off: uses the Fine tuning values.", "es": "Desactivado: usa los valores del Ajuste fino."}, "Detalhe": {"en": "Detail", "es": "Detalle"}, "Detalhe e cor desligados para preservar fluidez": {"en": "Detail and color turned off to preserve smoothness", "es": "Detalle y color desactivados para preservar la fluidez"}, "Diagnóstico": {"en": "Diagnostic", "es": "Diagnóstico"}, "Diagnóstico ligado": {"en": "Diagnostic on", "es": "Diagnóstico activado"}, "Direta": {"en": "Direct", "es": "Directa"}, "Direta→vídeo": {"en": "Direct→video", "es": "Directa→vídeo"}, "Disponível com a Fluidez ligada.": {"en": "Available with Smoothness on.", "es": "Disponible con la Fluidez activada."}, "Dispositivo WebGPU perdido: {0}": {"en": "WebGPU device lost: {0}", "es": "Dispositivo WebGPU perdido: {0}"}, "E": {"en": "W", "es": "E"}, "EASU + nitidez": {"en": "EASU + sharpening", "es": "EASU + nitidez"}, "ERRO": {"en": "ERROR", "es": "ERROR"}, "ESP +{0}": {"en": "WAIT +{0}", "es": "ESP +{0}"}, "ESPERA": {"en": "WAIT", "es": "ESPERA"}, "Encerrar e exportar medição": {"en": "Stop and export measurement", "es": "Finalizar y exportar medición"}, "Equilibrada": {"en": "Balanced", "es": "Equilibrada"}, "Equilíbrio padrão.": {"en": "Default balance.", "es": "Equilibrio predeterminado."}, "Erro WebGPU: {0}": {"en": "WebGPU error: {0}", "es": "Error de WebGPU: {0}"}, "Erro no tratamento": {"en": "Image treatment error", "es": "Error en el tratamiento"}, "Erro no tratamento: {0}": {"en": "Treatment error: {0}", "es": "Error en el tratamiento: {0}"}, "Erro: {0}": {"en": "Error: {0}", "es": "Error: {0}"}, "Escalador/nitidez": {"en": "Scaler/sharpening", "es": "Escalador/nitidez"}, "Escolhe o WebGL2, salvo numa GPU em que o WebGPU já foi medido com imagem igual e custo igual ou menor.": {"en": "Picks WebGL2, except on a GPU where WebGPU was already measured with the same image and equal or lower cost.", "es": "Elige WebGL2, salvo en una GPU donde WebGPU ya se midió con imagen igual y costo igual o menor."}, "Espera alta (+{0} ms).": {"en": "High wait (+{0} ms).", "es": "Espera alta (+{0} ms)."}, "Espera da Fluidez": {"en": "Smoothness wait", "es": "Espera de Fluidez"}, "Estabilidade em movimento": {"en": "Motion stability", "es": "Estabilidad en movimiento"}, "Estabilidade em movimento pedida, mas desligada pela redução automática de GPU.": {"en": "Motion stability requested, but turned off by the automatic GPU reduction.", "es": "Estabilidad en movimiento solicitada, pero desactivada por la reducción automática de GPU."}, "Este aparelho não informa o QP: estimando pela taxa de bits…": {"en": "This device does not report QP: estimating from bitrate…", "es": "Este dispositivo no informa el QP: estimando por la tasa de bits…"}, "Este navegador não permite a captura direta.": {"en": "This browser does not allow direct capture.", "es": "Este navegador no permite la captura directa."}, "Estimado pela taxa de bits (sem QP neste aparelho):": {"en": "Estimated from bitrate (no QP on this device):", "es": "Estimado por la tasa de bits (sin QP en este dispositivo):"}, "Estimado por fence (sem cronômetro de GPU neste navegador): limite superior, até a GPU concluir o quadro, com a fila. A redução automática segue a cadência.": {"en": "Fence estimate (no GPU timer in this browser): an upper bound, until the GPU finishes the frame, including the queue. Automatic reduction follows the cadence.", "es": "Estimado por fence (sin cronómetro de GPU en este navegador): límite superior, hasta que la GPU termina el cuadro, con la cola. La reducción automática sigue la cadencia."}, "Exibe cada quadro assim que chega: menor latência; o ritmo segue a rede.": {"en": "Shows each frame as soon as it arrives: lowest latency; pacing follows the network.", "es": "Muestra cada cuadro en cuanto llega: menor latencia; el ritmo sigue a la red."}, "Exibe no ritmo do servidor e corrige a oscilação da rede e da decodificação. Acrescenta poucos ms de espera.": {"en": "Shows at the server's pace and fixes network and decoding jitter. Adds a few ms of wait.", "es": "Muestra al ritmo del servidor y corrige la oscilación de la red y la decodificación. Añade pocos ms de espera."}, "Experimental: declara TV (Tizen) com tela 2560×1440 e pede 1440p ao servidor, que decide o que envia. Confira a resolução recebida no HUD.": {"en": "Experimental: declares a TV (Tizen) with a 2560×1440 display and asks the server for 1440p; the server decides what it sends. Check the received resolution on the HUD.", "es": "Experimental: declara una TV (Tizen) con pantalla 2560×1440 y pide 1440p al servidor, que decide qué envía. Comprueba la resolución recibida en el HUD."}, "FPS, ritmo, travadas e latência num canto pequeno.": {"en": "FPS, pacing, stutters and latency in a small corner.", "es": "FPS, ritmo, tirones y latencia en una esquina pequeña."}, "Fechar": {"en": "Close", "es": "Cerrar"}, "Fixada em {0} Hz pelo app": {"en": "Locked at {0} Hz by the app", "es": "Fijada en {0} Hz por la app"}, "Fixe a tela em 60/120 Hz.": {"en": "Lock the screen at 60/120 Hz.", "es": "Fija la pantalla en 60/120 Hz."}, "Fluidez": {"en": "Smoothness", "es": "Fluidez"}, "Fluidez, latência, rede e imagem.": {"en": "Smoothness, latency, network and image.", "es": "Fluidez, latencia, red e imagen."}, "Fluidez: processa cada quadro ao chegar e o exibe num relógio constante. Equilibrada segue o servidor; Máxima impõe 30/60 fixo.": {"en": "Smoothness: processes each frame on arrival and shows it on a steady clock. Balanced follows the server; Maximum forces a fixed 30/60.", "es": "Fluidez: procesa cada cuadro al llegar y lo muestra con un reloj constante. Equilibrada sigue al servidor; Máxima impone 30/60 fijo."}, "Fluxo de vídeo encerrado": {"en": "Video stream ended", "es": "Flujo de video finalizado"}, "Framebuffer incompleto": {"en": "Incomplete framebuffer", "es": "Framebuffer incompleto"}, "GPU perto do limite (estimativa): se o ritmo cair, reduza a Resolução de saída.": {"en": "GPU near its limit (estimate): if the pace drops, lower the Output resolution.", "es": "GPU cerca del límite (estimación): si el ritmo cae, reduce la Resolución de salida."}, "Grava tempos de GPU e ritmo; exporta um JSON. Não mede a latência do controle.": {"en": "Records GPU times and pacing; exports a JSON. Does not measure controller latency.", "es": "Graba tiempos de GPU y ritmo; exporta un JSON. No mide la latencia del mando."}, "Impedir queda de resolução": {"en": "Prevent resolution drops", "es": "Evitar caída de resolución"}, "Impedir queda de resolução ativo: o site informa ao servidor {0} ms de decodificação (real: {1} ms).": {"en": "Prevent resolution drops is on: the site reports {0} ms of decoding to the server (actual: {1} ms).", "es": "Evitar caída de resolución activo: el sitio informa al servidor {0} ms de decodificación (real: {1} ms)."}, "Impedir queda de resolução ativo: o site informa ao servidor {0} ms de decodificação.": {"en": "Prevent resolution drops is on: the site reports {0} ms of decoding to the server.", "es": "Evitar caída de resolución activo: el sitio informa al servidor {0} ms de decodificación."}, "Indicadores e ferramentas": {"en": "Indicators and tools", "es": "Indicadores y herramientas"}, "Indicadores no jogo": {"en": "In-game indicators", "es": "Indicadores en el juego"}, "Indicadores: {0}": {"en": "Indicators: {0}", "es": "Indicadores: {0}"}, "Indisponível: {0}": {"en": "Unavailable: {0}", "es": "No disponible: {0}"}, "Inferior direito": {"en": "Bottom right", "es": "Inferior derecha"}, "Inferior esquerdo": {"en": "Bottom left", "es": "Inferior izquierda"}, "Iniciar medição": {"en": "Start measurement", "es": "Iniciar medición"}, "Ir para Renderizador": {"en": "Go to Renderer", "es": "Ir a Renderizador"}, "Leve": {"en": "Light", "es": "Ligero"}, "Liga na próxima sessão (reabra o jogo ou recarregue).": {"en": "Turns on next session (reopen the game or reload).", "es": "Se activa en la próxima sesión (reabre el juego o recarga)."}, "Ligado": {"en": "On", "es": "Activado"}, "Ligar Fluidez": {"en": "Turn on Smoothness", "es": "Activar Fluidez"}, "Limpeza desligada para preservar fluidez": {"en": "Cleanup turned off to preserve smoothness", "es": "Limpieza desactivada para preservar la fluidez"}, "Limpeza espacial": {"en": "Spatial cleanup", "es": "Limpieza espacial"}, "Lê os quadros do elemento de vídeo (mais compatível).": {"en": "Reads frames from the video element (more compatible).", "es": "Lee los cuadros del elemento de vídeo (más compatible)."}, "Mais contorno e textura; mais cintilação em movimento.": {"en": "More edges and texture; more flicker in motion.", "es": "Más contorno y textura; más parpadeo en movimiento."}, "Mais limpeza de blocos e degradês para streams muito comprimidos.": {"en": "More block and gradient cleanup for heavily compressed streams.", "es": "Más limpieza de bloques y degradados para streams muy comprimidos."}, "Mantém a resolução do stream.": {"en": "Keeps the stream resolution.", "es": "Mantiene la resolución del stream."}, "Mantém mais etapas; risco de queda de quadros.": {"en": "Keeps more stages; risk of dropped frames.", "es": "Mantiene más etapas; riesgo de caída de cuadros."}, "Medindo {0}": {"en": "Measuring {0}", "es": "Midiendo {0}"}, "Medindo · {0}": {"en": "Measuring · {0}", "es": "Midiendo · {0}"}, "Medição": {"en": "Measurement", "es": "Medición"}, "Medição exportada": {"en": "Measurement exported", "es": "Medición exportada"}, "Medição sem quadros tratados: nada exportado": {"en": "Measurement with no treated frames: nothing exported", "es": "Medición sin cuadros tratados: nada exportado"}, "Menos passes na GPU: saída nativa, sem degradês nem detalhe.": {"en": "Fewer GPU passes: native output, no gradients or detail.", "es": "Menos pasadas en la GPU: salida nativa, sin degradados ni detalle."}, "Mesmos filtros em WebGPU, temporal incluído: lê o quadro sem cópia e mede a GPU com timestamp. A Reconstrução neural continua no WebGL2. Se falhar, volta ao WebGL2 sem recarregar.": {"en": "Same filters on WebGPU, temporal included: reads the frame without a copy and times the GPU with timestamps. Neural reconstruction stays on WebGL2. If it fails, it falls back to WebGL2 without reloading.", "es": "Mismos filtros en WebGPU, temporal incluido: lee el cuadro sin copia y mide la GPU con timestamp. La Reconstrucción neuronal sigue en WebGL2. Si falla, vuelve a WebGL2 sin recargar."}, "Mostrar +1 aviso": {"en": "Show +1 warning", "es": "Mostrar +1 aviso"}, "Mostrar +{0} avisos": {"en": "Show +{0} warnings", "es": "Mostrar +{0} avisos"}, "Mostrar menos": {"en": "Show less", "es": "Mostrar menos"}, "Máxima": {"en": "Maximum", "es": "Máxima"}, "Método": {"en": "Method", "es": "Método"}, "NIT": {"en": "SHRP", "es": "NIT"}, "Nada sobre o jogo.": {"en": "Nothing over the game.", "es": "Nada sobre el juego."}, "Nativa": {"en": "Native", "es": "Nativa"}, "Nativo": {"en": "Native", "es": "Nativo"}, "Natural": {"en": "Natural", "es": "Natural"}, "Nenhum jogo em andamento. Vídeos na página: {0}, com stream WebRTC: {1}.": {"en": "No game in progress. Videos on the page: {0}, with WebRTC stream: {1}.", "es": "Ningún juego en curso. Vídeos en la página: {0}, con stream WebRTC: {1}."}, "Nenhum quadro da captura direta: usando o vídeo": {"en": "No frames from direct capture: using the video", "es": "Ningún cuadro de la captura directa: usando el video"}, "Nenhuma medição em andamento": {"en": "No measurement in progress", "es": "Ninguna medición en curso"}, "Nenhuma redução automática": {"en": "No automatic reduction", "es": "Ninguna reducción automática"}, "Nitidez": {"en": "Sharpness", "es": "Nitidez"}, "Nitidez 2: menos cintilação de textura, aparência de console.": {"en": "Sharpness 2: less texture flicker, console look.", "es": "Nitidez 2: menos parpadeo de textura, aspecto de consola."}, "Nitidez e imagem": {"en": "Sharpness and image", "es": "Nitidez e imagen"}, "Nitidez {0}": {"en": "Sharpness {0}", "es": "Nitidez {0}"}, "No celular, o modo Compacto usa a faixa preta lateral quando houver espaço.": {"en": "On phones, Compact mode uses the black side bar when there is room.", "es": "En el móvil, el modo Compacto usa la franja negra lateral cuando hay espacio."}, "Nunca": {"en": "Never", "es": "Nunca"}, "Nunca reduz o tratamento automaticamente.": {"en": "Never reduces the treatment automatically.", "es": "Nunca reduce el tratamiento automáticamente."}, "Nítido": {"en": "Sharp", "es": "Nítido"}, "O corte vale até mudar a imagem: Religar mede de novo (a GPU pode não acompanhar), ou Aliviar GPU = Nunca.": {"en": "The cut lasts until the image changes: Re-enable measures again (the GPU may not keep up), or Ease GPU = Never.", "es": "El corte vale hasta cambiar la imagen: Reactivar mide de nuevo (la GPU puede no dar abasto), o Aliviar GPU = Nunca."}, "O corte vale até mudar a imagem: Religar mede de novo (a GPU pode não acompanhar), ou Aliviar GPU = Nunca. Sem ela, o antialiasing roda no passe espacial.": {"en": "The cut lasts until the image changes: Re-enable measures again (the GPU may not keep up), or Ease GPU = Never. Without it, antialiasing runs in the spatial pass.", "es": "El corte vale hasta cambiar la imagen: Reactivar mide de nuevo (la GPU puede no dar abasto), o Aliviar GPU = Nunca. Sin ella, el antialiasing corre en la pasada espacial."}, "O jogo/servidor está irregular. A Fluidez Auto passa para a Máxima.": {"en": "The game/server is irregular. Smoothness Auto switches to Maximum.", "es": "El juego/servidor es irregular. La Fluidez Auto pasa a Máxima."}, "O jogo/servidor está irregular. A Fluidez Máxima uniformiza (com mais espera).": {"en": "The game/server is uneven. Maximum Smoothness evens it out (with more wait).", "es": "El juego/servidor es irregular. La Fluidez Máxima lo uniformiza (con más espera)."}, "O navegador decide.": {"en": "The browser decides.", "es": "El navegador decide."}, "O que o site pede: neste celular costuma ser 720p (H.264 Baseline).": {"en": "What the site asks for: on this phone usually 720p (H.264 Baseline).", "es": "Lo que pide el sitio: en este móvil suele ser 720p (H.264 Baseline)."}, "O renderizador de sempre.": {"en": "The usual renderer.", "es": "El renderizador de siempre."}, "O servidor está enviando {0}p.": {"en": "The server is sending {0}p.", "es": "El servidor está enviando {0}p."}, "O sistema decide a taxa": {"en": "The system decides the rate", "es": "El sistema decide la tasa"}, "O sistema manteve a tela a {0} Hz apesar do pedido de {1} Hz: mude a taxa nas configurações do Android.": {"en": "The system kept the display at {0} Hz despite the {1} Hz request: change the rate in the Android settings.", "es": "El sistema mantuvo la pantalla a {0} Hz pese a la petición de {1} Hz: cambia la tasa en los ajustes de Android."}, "O site informa ao servidor o tempo de decodificação do aparelho; com ~21 ms (Poco F7) o servidor derruba o 1080p para 720p em ~15 s. Ligado, o site informa no máximo 8 ms; a telemetria do painel continua mostrando o tempo real. Se o vídeo atrasar ou travar, desligue. Vale no próximo jogo.": {"en": "The site reports the device's decoding time to the server; at ~21 ms (Poco F7) the server drops 1080p to 720p in ~15 s. When on, the site reports at most 8 ms; the panel telemetry still shows the real time. If the video lags or freezes, turn it off. Applies next game.", "es": "El sitio informa al servidor el tiempo de decodificación del dispositivo; con ~21 ms (Poco F7) el servidor baja de 1080p a 720p en ~15 s. Activado, el sitio informa como máximo 8 ms; la telemetría del panel sigue mostrando el tiempo real. Si el vídeo se retrasa o se congela, desactívalo. Vale en el próximo juego."}, "ORIG": {"en": "ORIG", "es": "ORIG"}, "ORIGINAL": {"en": "ORIGINAL", "es": "ORIGINAL"}, "Onde nasce a oscilação": {"en": "Where the jitter starts", "es": "Dónde nace la oscilación"}, "Original": {"en": "Original", "es": "Original"}, "Oscilação no aparelho/tela.": {"en": "Jitter on the device/screen.", "es": "Oscilación en el dispositivo/pantalla."}, "Oscilação no aparelho/tela. Ative a Fluidez.": {"en": "Jitter on the device/screen. Turn on Smoothness.", "es": "Oscilación en el dispositivo/pantalla. Activa la Fluidez."}, "PERDA": {"en": "LOSS", "es": "PÉRDIDA"}, "PERDA {0}%": {"en": "LOSS {0}%", "es": "PÉRDIDA {0}%"}, "PUL {0}": {"en": "SKIP {0}", "es": "OMIT {0}"}, "Padrão anterior (v9): nitidez 3, Compressão 50%, Degradês 30%, Detalhe 20%. Mais GPU.": {"en": "Previous default (v9): sharpness 3, Compression 50%, Gradients 30%, Detail 20%. More GPU.", "es": "Estándar anterior (v9): nitidez 3, Compresión 50%, Degradados 30%, Detalle 20%. Más GPU."}, "Padrão da Spec 3: nitidez 2, degradês 60%, sem Compressão nem Detalhe (menos GPU, índice visual maior).": {"en": "Spec 3 default: sharpness 2, gradients 60%, no Compression or Detail (less GPU, higher visual score).", "es": "Estándar de la Spec 3: nitidez 2, degradados 60%, sin Compresión ni Detalle (menos GPU, mayor índice visual)."}, "Padrão v9": {"en": "v9 default", "es": "Estándar v9"}, "Para voltar: Restaurar tratamento, ou Aliviar GPU = Nunca (a GPU pode não acompanhar).": {"en": "To undo: Reset treatment, or Ease GPU = Never (the GPU may not keep up).", "es": "Para volver: Restablecer tratamiento, o Aliviar GPU = Nunca (la GPU puede no dar abasto)."}, "Pausado durante a Comparação.": {"en": "Paused during Comparison.", "es": "En pausa durante la Comparación."}, "Pede ao navegador um alvo de buffer. Mais buffer deixa o ritmo mais regular, com mais latência. Não garante um atraso máximo.": {"en": "Asks the browser for a buffer target. More buffer makes pacing steadier, with more latency. Does not guarantee a maximum delay.", "es": "Pide al navegador un objetivo de búfer. Más búfer da un ritmo más regular, con más latencia. No garantiza un retraso máximo."}, "Perda de pacotes de {0}%.": {"en": "{0}% packet loss.", "es": "Pérdida de paquetes del {0}%."}, "Perfil": {"en": "Profile", "es": "Perfil"}, "Perfil {0}": {"en": "Profile {0}", "es": "Perfil {0}"}, "Personalizado": {"en": "Custom", "es": "Personalizado"}, "Prefira Wi-Fi 5 GHz ou cabo.": {"en": "Prefer 5 GHz Wi-Fi or a cable.", "es": "Prefiere Wi-Fi de 5 GHz o cable."}, "Preparando o WebGPU (compilação dos shaders)": {"en": "Preparing WebGPU (compiling shaders)", "es": "Preparando WebGPU (compilación de shaders)"}, "Preparando o WebGPU…": {"en": "Preparing WebGPU…", "es": "Preparando WebGPU…"}, "Pronta": {"en": "Ready", "es": "Lista"}, "Pulados": {"en": "Skipped", "es": "Saltados"}, "Quadros": {"en": "Frames", "es": "Cuadros"}, "Quadros pulados antes do tratamento: a Fluidez com captura direta evita isso.": {"en": "Frames skipped before the treatment: Smoothness with direct capture avoids this.", "es": "Cuadros saltados antes del tratamiento: la Fluidez con captura directa lo evita."}, "Quadros pulados antes do tratamento: a captura direta evita isso.": {"en": "Frames skipped before the treatment: direct capture avoids this.", "es": "Cuadros saltados antes del tratamiento: la captura directa lo evita."}, "Quadros pulados: a GPU está sem folga. Reduza a Resolução de saída ou o limite da GPU.": {"en": "Skipped frames: the GPU has no headroom. Lower the Output resolution or the GPU limit.", "es": "Cuadros saltados: la GPU no tiene margen. Reduce la Resolución de salida o el límite de GPU."}, "RIT": {"en": "PACE", "es": "RIT"}, "RITMO NA TELA": {"en": "ON-SCREEN PACING", "es": "RITMO EN PANTALLA"}, "Realça as mesmas frequências finas que a Nitidez. Os perfis vão até 35%; excesso vira halo e cintilação.": {"en": "Boosts the same fine frequencies as Sharpness. Profiles go up to 35%; too much becomes halos and flicker.", "es": "Realza las mismas frecuencias finas que la Nitidez. Los perfiles llegan al 35%; el exceso se vuelve halo y parpadeo."}, "Recebe cada quadro direto do decodificador: evita quadros pulados.": {"en": "Gets each frame straight from the decoder: avoids skipped frames.", "es": "Recibe cada cuadro directo del decodificador: evita cuadros saltados."}, "Recomendado: contorno limpo.": {"en": "Recommended: clean edges.", "es": "Recomendado: contorno limpio."}, "Reconstrução neural": {"en": "Neural reconstruction", "es": "Reconstrucción neuronal"}, "Reconstrução neural (experimental): limpa blocos antes da nitidez; +45% de GPU em sessão a 30 FPS (bancada do Poco), com qualquer valor acima de 0. Degradês altos e Antialiasing suavizam textura.": {"en": "Neural reconstruction (experimental): cleans blocks before sharpening; +45% GPU in a 30 FPS session (Poco test bench), at any value above 0. High Gradients and Antialiasing soften texture.", "es": "Reconstrucción neuronal (experimental): limpia bloques antes de la nitidez; +45% de GPU en sesión a 30 FPS (prueba del Poco), con cualquier valor por encima de 0. Degradados altos y Antialiasing suavizan la textura."}, "Reconstrução neural desligada para preservar fluidez": {"en": "Neural reconstruction turned off to preserve smoothness", "es": "Reconstrucción neuronal desactivada para preservar la fluidez"}, "Reconstrução neural pedida, mas não está rodando: desligada pela redução automática de GPU.": {"en": "Neural reconstruction requested but not running: turned off by the automatic GPU reduction.", "es": "Reconstrucción neuronal solicitada, pero no se ejecuta: desactivada por la reducción automática de GPU."}, "Reconstrução neural pedida, mas não está rodando: esta GPU não renderiza em ponto flutuante (EXT_color_buffer_float).": {"en": "Neural reconstruction requested but not running: this GPU cannot render to floating point (EXT_color_buffer_float).", "es": "Reconstrucción neuronal solicitada, pero no se ejecuta: esta GPU no renderiza en punto flotante (EXT_color_buffer_float)."}, "Rede": {"en": "Network", "es": "Red"}, "Rede (RTT)": {"en": "Network (RTT)", "es": "Red (RTT)"}, "Rede treinada em streams H.264 limpa blocos antes da nitidez. +45% de GPU em sessão a 30 FPS na bancada do Poco; qualquer valor acima de 0 custa o mesmo.": {"en": "A network trained on H.264 streams cleans blocks before sharpening. +45% GPU in a 30 FPS session on the Poco test bench; any value above 0 costs the same.", "es": "Red entrenada con streams H.264 limpia bloques antes de la nitidez. +45% de GPU en sesión a 30 FPS en la prueba del Poco; cualquier valor por encima de 0 cuesta lo mismo."}, "Reduz cintilação entre quadros. Custa GPU.": {"en": "Reduces flicker between frames. Costs GPU.", "es": "Reduce el parpadeo entre cuadros. Cuesta GPU."}, "Referência: só a nitidez, sem limpeza.": {"en": "Reference: sharpening only, no cleanup.", "es": "Referencia: solo la nitidez, sin limpieza."}, "Reiniciar medição": {"en": "Restart measurement", "es": "Reiniciar medición"}, "Religar": {"en": "Re-enable", "es": "Reactivar"}, "Renderiza na altura real do vídeo na tela (FSR + nitidez no tamanho final). Em HDMI 1080p fica nativa.": {"en": "Renders at the video's real on-screen height (FSR + sharpening at final size). On 1080p HDMI it stays native.", "es": "Renderiza a la altura real del vídeo en pantalla (FSR + nitidez en el tamaño final). En HDMI 1080p queda nativa."}, "Renderizador": {"en": "Renderer", "es": "Renderizador"}, "Renderizador não é WebGL2: o tratamento está desligado.": {"en": "Renderer is not WebGL2: image treatment is off.", "es": "El renderizador no es WebGL2: el tratamiento está desactivado."}, "Resolução alvo abaixo de 1080p.": {"en": "Target resolution below 1080p.", "es": "Resolución objetivo inferior a 1080p."}, "Resolução de saída": {"en": "Output resolution", "es": "Resolución de salida"}, "Resolução do stream": {"en": "Stream resolution", "es": "Resolución del stream"}, "Restaurar tratamento": {"en": "Reset treatment", "es": "Restablecer tratamiento"}, "Ritmo": {"en": "Pacing", "es": "Ritmo"}, "Ritmo estável.": {"en": "Steady pacing.", "es": "Ritmo estable."}, "Ritmo fixo de 30/60 FPS; corrige também jogo/servidor irregular. Um pouco mais de espera.": {"en": "Fixed 30/60 FPS pacing; also fixes an uneven game/server. A bit more wait.", "es": "Ritmo fijo de 30/60 FPS; corrige también juego/servidor irregular. Algo más de espera."}, "Ritmo oscilando.": {"en": "Pacing fluctuating.", "es": "Ritmo oscilando."}, "Rodando": {"en": "Running", "es": "Activa"}, "SEM NEURAL": {"en": "NO NEURAL", "es": "SIN NEURAL"}, "SEM QUADROS": {"en": "NO FRAMES", "es": "SIN CUADROS"}, "SERVIDOR": {"en": "SERVER", "es": "SERVIDOR"}, "SGSR (menos GPU)": {"en": "SGSR (less GPU)", "es": "SGSR (menos GPU)"}, "Salvo para todos os jogos · Tratamento de imagem {0}": {"en": "Saved for all games · Image treatment {0}", "es": "Guardado para todos los juegos · Tratamiento de imagen {0}"}, "Saída Auto: renderiza na altura real do vídeo na tela; em celulares usa FSR e aplica a nitidez no tamanho final; em HDMI 1080p fica nativa.": {"en": "Auto output: renders at the video's real on-screen height; on phones it uses FSR and sharpens at final size; on 1080p HDMI it stays native.", "es": "Salida Auto: renderiza a la altura real del vídeo en pantalla; en móviles usa FSR y aplica la nitidez en el tamaño final; en HDMI 1080p queda nativa."}, "Saída reduzida para {0} para preservar fluidez": {"en": "Output reduced to {0} to preserve smoothness", "es": "Salida reducida a {0} para preservar la fluidez"}, "Script ativo em {0} ({1} v{2}, sem Better xCloud)": {"en": "Script active on {0} ({1} v{2}, without Better xCloud)", "es": "Script activo en {0} ({1} v{2}, sin Better xCloud)"}, "Segue o Processamento do menu do Better xCloud (CAS/USM).": {"en": "Follows Processing in the Better xCloud menu (CAS/USM).", "es": "Sigue el Procesamiento del menú de Better xCloud (CAS/USM)."}, "Seletiva": {"en": "Selective", "es": "Selectiva"}, "Seletiva (v8) preserva textura; Clássica é a referência da v7.1.": {"en": "Selective (v8) keeps texture; Classic is the v7.1 reference.", "es": "Selectiva (v8) conserva la textura; Clásica es la referencia de la v7.1."}, "Sem adaptador WebGPU": {"en": "No WebGPU adapter", "es": "Sin adaptador WebGPU"}, "Sem cronômetro de GPU neste navegador, 3, 6 e 10 ms se comportam igual: a redução segue a cadência (quadros na tela × recebidos) e só Nunca a desliga. Quando reduz, {0}": {"en": "Without a GPU timer in this browser, 3, 6 and 10 ms behave the same: reduction follows the cadence (frames shown × received) and only Never turns it off. When it reduces, it {0}", "es": "Sin cronómetro de GPU en este navegador, 3, 6 y 10 ms se comportan igual: la reducción sigue la cadencia (cuadros en pantalla × recibidos) y solo Nunca la desactiva. Cuando reduce, {0}"}, "Sem cronômetro de GPU neste navegador: o valor virá de um fence (limite superior); a redução automática segue a cadência.": {"en": "No GPU timer in this browser: the value will come from a fence (upper bound); automatic reduction follows the cadence.", "es": "Sin cronómetro de GPU en este navegador: el valor vendrá de un fence (límite superior); la reducción automática sigue la cadencia."}, "Sem dados de ritmo ainda.": {"en": "No pacing data yet.", "es": "Aún no hay datos de ritmo."}, "Sem dispositivo WebGPU: {0}": {"en": "No WebGPU device: {0}", "es": "Sin dispositivo WebGPU: {0}"}, "Sem estatísticas do stream (abra um jogo).": {"en": "No stream statistics (open a game).", "es": "Sin estadísticas del stream (abre un juego)."}, "Sem float": {"en": "No float", "es": "Sin float"}, "Sem menu do Better xCloud neste site: aplica o processamento salvo ({0}; CAS por padrão).": {"en": "No Better xCloud menu on this site: applies the saved processing ({0}; CAS by default).", "es": "Sin menú de Better xCloud en este sitio: aplica el procesamiento guardado ({0}; CAS por defecto)."}, "Sem quadros recentes do tratamento. Entre num jogo: a imagem é filtrada assim que o stream começa.": {"en": "No recent treated frames. Enter a game: the image is filtered as soon as the stream starts.", "es": "Sin cuadros recientes del tratamiento. Entra en un juego: la imagen se filtra en cuanto empieza el stream."}, "Sem quadros recentes do tratamento. Selecione WebGL2 durante o jogo para filtrar a imagem.": {"en": "No recent treated frames. Select WebGL2 during the game to filter the image.", "es": "Sin cuadros recientes del tratamiento. Selecciona WebGL2 durante el juego para filtrar la imagen."}, "Sem tratamento ativo para medir": {"en": "No active treatment to measure", "es": "Sin tratamiento activo para medir"}, "Sistema": {"en": "System", "es": "Sistema"}, "Snapdragon GSR 1 amplia e dá nitidez numa passada só: menos GPU, um pouco menos de detalhe. Substitui o Método só quando a saída é maior que o stream; em saída nativa fica a nitidez atual.": {"en": "Snapdragon GSR 1 upscales and sharpens in a single pass: less GPU, slightly less detail. Replaces Method only when the output is larger than the stream; at native output the current sharpening stays.", "es": "Snapdragon GSR 1 amplía y da nitidez en una sola pasada: menos GPU, algo menos de detalle. Sustituye al Método solo cuando la salida es mayor que el stream; en salida nativa queda la nitidez actual."}, "Soma de médias e percentis de trechos diferentes, que podem se sobrepor: uma estimativa, não uma medida. Não é o atraso do controle à tela (não inclui controle, jogo, compositor nem tela).": {"en": "Sum of means and percentiles of different stages, which may overlap: an estimate, not a measurement. Not the controller-to-screen delay (excludes controller, game, compositor and screen).", "es": "Suma de medias y percentiles de tramos distintos, que pueden solaparse: una estimación, no una medida. No es el retraso del mando a la pantalla (no incluye mando, juego, compositor ni pantalla)."}, "Stream encontrado: aguardando o primeiro quadro.": {"en": "Stream found: waiting for the first frame.", "es": "Stream encontrado: esperando el primer cuadro."}, "Stream encontrado: iniciando WebGL2…": {"en": "Stream found: starting WebGL2…", "es": "Stream encontrado: iniciando WebGL2…"}, "Suavidade": {"en": "Smoothing", "es": "Suavidad"}, "Suavidade 33 ms": {"en": "Smoothing 33 ms", "es": "Suavidad 33 ms"}, "Suavidade: pede um alvo de buffer ao navegador, que pode ajustá-lo; mais regularidade com mais latência, sem atraso máximo garantido.": {"en": "Smoothing: asks the browser for a buffer target, which it may adjust; steadier with more latency, no guaranteed maximum delay.", "es": "Suavidad: pide al navegador un objetivo de búfer, que puede ajustarlo; más regularidad con más latencia, sin retraso máximo garantizado."}, "Suaviza degraus de bloco em áreas lisas; não remove ringing nem mosquito. Pouco efeito acima de ~10 Mb/s.": {"en": "Smooths block steps in flat areas; does not remove ringing or mosquito noise. Little effect above ~10 Mb/s.", "es": "Suaviza escalones de bloque en zonas lisas; no elimina ringing ni mosquito. Poco efecto por encima de ~10 Mb/s."}, "Suaviza faixas em céus e sombras; alto demais apaga textura e borra bordas suaves de baixo contraste.": {"en": "Smooths banding in skies and shadows; too high erases texture and blurs soft low-contrast edges.", "es": "Suaviza bandas en cielos y sombras; demasiado alto borra textura y bordes suaves de bajo contraste."}, "Suaviza serrilhado; também suaviza textura.": {"en": "Smooths jaggies; also softens texture.", "es": "Suaviza el dentado; también suaviza la textura."}, "Substituída pela Nitidez do Tratamento de imagem": {"en": "Replaced by Image treatment Sharpness", "es": "Sustituida por la Nitidez del Tratamiento de imagen"}, "Superior direito": {"en": "Top right", "es": "Superior derecha"}, "Superior esquerdo": {"en": "Top left", "es": "Superior izquierda"}, "SÓ NITIDEZ": {"en": "SHARPEN ONLY", "es": "SOLO NITIDEZ"}, "Só nitidez": {"en": "Sharpen only", "es": "Solo nitidez"}, "Só para PC em jogos a 30 FPS: ritmo mais estável. A 60 FPS mostrou menos quadros (44 em vez de 58) e no celular não ganhou. Pode causar tearing (imagem rasgada). Vale na próxima sessão.": {"en": "PC only, for 30 FPS games: steadier pacing. At 60 FPS it showed fewer frames (44 instead of 58) and on phones it did not help. May cause tearing. Applies next session.", "es": "Solo para PC en juegos a 30 FPS: ritmo más estable. A 60 FPS mostró menos cuadros (44 en vez de 58) y en el móvil no mejoró. Puede causar tearing (imagen rasgada). Vale en la próxima sesión."}, "Só para telas 1440p ou maiores; acima da tela só custa GPU.": {"en": "Only for 1440p or larger screens; above the screen it only costs GPU.", "es": "Solo para pantallas 1440p o mayores; por encima de la pantalla solo cuesta GPU."}, "Só para telas 4K; custo alto de GPU.": {"en": "Only for 4K screens; high GPU cost.", "es": "Solo para pantallas 4K; alto costo de GPU."}, "TELA": {"en": "SCREEN", "es": "PANTALLA"}, "TRATANDO": {"en": "PROCESSING", "es": "PROCESANDO"}, "TRAV": {"en": "HITCH", "es": "TIRÓN"}, "Taxa da tela": {"en": "Screen refresh rate", "es": "Tasa de pantalla"}, "Tela a {0} Hz com jogo a 60 FPS: o ritmo fica irregular. Use 60 Hz em Taxa da tela.": {"en": "Display at {0} Hz with a 60 FPS game: pacing gets uneven. Use 60 Hz in Screen refresh rate.", "es": "Pantalla a {0} Hz con juego a 60 FPS: el ritmo se vuelve irregular. Usa 60 Hz en Tasa de pantalla."}, "Tela em {0} Hz não é múltiplo de {1} FPS: use 60 ou 120 Hz.": {"en": "Screen at {0} Hz is not a multiple of {1} FPS: use 60 or 120 Hz.", "es": "Pantalla a {0} Hz no es múltiplo de {1} FPS: usa 60 o 120 Hz."}, "Tela em {0}p: saída maior só aumenta custo. Use Auto.": {"en": "Display is {0}p: a larger output only adds cost. Use Auto.", "es": "Pantalla en {0}p: una salida mayor solo aumenta el costo. Usa Auto."}, "Temporal desligado para preservar fluidez": {"en": "Temporal turned off to preserve smoothness", "es": "Temporal desactivado para preservar la fluidez"}, "Temporal desligado para preservar fluidez (antialiasing passa ao passe espacial)": {"en": "Temporal turned off to preserve smoothness (antialiasing moves to the spatial pass)", "es": "Temporal desactivado para preservar la fluidez (el antialiasing pasa al pase espacial)"}, "Reconstrução neural só roda no WebGL2: usando WebGL2": {"en": "Neural reconstruction only runs on WebGL2: using WebGL2", "es": "La Reconstrucción neuronal solo funciona en WebGL2: usando WebGL2"}, "Tratada": {"en": "Treated", "es": "Tratada"}, "Tratamento": {"en": "Treatment", "es": "Tratamiento"}, "Tratamento (GPU p95)": {"en": "Treatment (GPU p95)", "es": "Tratamiento (GPU p95)"}, "Tratamento (GPU ≈ fence, p95)": {"en": "Treatment (GPU ≈ fence, p95)", "es": "Tratamiento (GPU ≈ fence, p95)"}, "Tratamento completo (use esta para jogar).": {"en": "Full treatment (use this to play).", "es": "Tratamiento completo (usa esta para jugar)."}, "Tratamento de imagem": {"en": "Image treatment", "es": "Tratamiento de imagen"}, "Tratamento ligado ao vídeo do jogo: {0} ({1})": {"en": "Treatment bound to the game video: {0} ({1})", "es": "Tratamiento vinculado al vídeo del juego: {0} ({1})"}, "Tratamento restaurado": {"en": "Treatment reset", "es": "Tratamiento restablecido"}, "Travadas": {"en": "Stutters", "es": "Tirones"}, "Usa a Equilibrada e passa sozinha para a Máxima quando o jogo/servidor fica irregular; volta quando estabiliza.": {"en": "Uses Balanced and switches to Maximum by itself when the game/server becomes irregular; switches back once it is steady.", "es": "Usa Equilibrada y pasa sola a Máxima cuando el juego/servidor se vuelve irregular; vuelve cuando se estabiliza."}, "Usar Auto": {"en": "Use Auto", "es": "Usar Auto"}, "Usar Equilibrada": {"en": "Use Balanced", "es": "Usar Equilibrada"}, "Usar Máxima": {"en": "Use Maximum", "es": "Usar Máxima"}, "Usar captura direta": {"en": "Use direct capture", "es": "Usar captura directa"}, "Usar {0} Hz": {"en": "Use {0} Hz", "es": "Usar {0} Hz"}, "Vale no próximo jogo: saia e entre de novo.": {"en": "Applies next game: exit and enter again.", "es": "Vale en el próximo juego: sal y vuelve a entrar."}, "Vale também para a referência Só nitidez.": {"en": "Also applies to the Sharpen only reference.", "es": "También vale para la referencia Solo nitidez."}, "Valor salvo fora das opções; escolha uma para substituí-lo.": {"en": "Saved value is not an option; pick one to replace it.", "es": "Valor guardado fuera de las opciones; elige una para reemplazarlo."}, "Valores ajustados à mão. Escolha um perfil para voltar a um ponto medido.": {"en": "Hand-tuned values. Pick a profile to return to a measured point.", "es": "Valores ajustados a mano. Elige un perfil para volver a un punto medido."}, "Volta o tratamento ao padrão medido. Os indicadores no jogo não mudam.": {"en": "Returns the treatment to the measured default. In-game indicators do not change.", "es": "Devuelve el tratamiento al valor medido predeterminado. Los indicadores en el juego no cambian."}, "Vídeo": {"en": "Video", "es": "Vídeo"}, "Vídeo puro, sem tratamento.": {"en": "Raw video, no treatment.", "es": "Vídeo puro, sin tratamiento."}, "Vídeo recebido": {"en": "Received video", "es": "Vídeo recibido"}, "WebGL2 indisponível neste navegador.": {"en": "WebGL2 unavailable in this browser.", "es": "WebGL2 no disponible en este navegador."}, "WebGPU falhou, usando WebGL2: {0}": {"en": "WebGPU failed, using WebGL2: {0}", "es": "WebGPU falló, usando WebGL2: {0}"}, "WebGPU indisponível": {"en": "WebGPU unavailable", "es": "WebGPU no disponible"}, "WebGPU indisponível neste navegador: usando WebGL2": {"en": "WebGPU unavailable in this browser: using WebGL2", "es": "WebGPU no disponible en este navegador: usando WebGL2"}, "aceito": {"en": "accepted", "es": "aceptado"}, "adaptado": {"en": "adapted", "es": "adaptado"}, "aguardando quadro": {"en": "waiting for frame", "es": "esperando cuadro"}, "aguardando vídeo": {"en": "waiting for video", "es": "esperando vídeo"}, "alvo {0} ms": {"en": "target {0} ms", "es": "objetivo {0} ms"}, "automático": {"en": "automatic", "es": "automático"}, "captura direta": {"en": "direct capture", "es": "captura directa"}, "de {0}": {"en": "of {0}", "es": "de {0}"}, "desc": {"en": "drop", "es": "desc"}, "descartados": {"en": "dropped", "es": "descartados"}, "desconhecido": {"en": "unknown", "es": "desconocido"}, "desliga nesta ordem: estabilidade, saída, antialiasing, neural, degradês, limpeza, detalhe.": {"en": "turns off in this order: stability, output, antialiasing, neural, gradients, cleanup, detail.", "es": "desactiva en este orden: estabilidad, salida, antialiasing, neuronal, degradados, limpieza, detalle."}, "desligada": {"en": "off", "es": "desactivada"}, "desligados": {"en": "off", "es": "desactivados"}, "falha no tratamento": {"en": "treatment failure", "es": "fallo del tratamiento"}, "falhou": {"en": "failed", "es": "falló"}, "hardware": {"en": "hardware", "es": "hardware"}, "limpeza ×{0} · degradês ×{1} · detalhe ×{2}": {"en": "cleanup ×{0} · gradients ×{1} · detail ×{2}", "es": "limpieza ×{0} · degradados ×{1} · detalle ×{2}"}, "médio": {"en": "mean", "es": "medio"}, "nativa": {"en": "native", "es": "nativa"}, "não informada": {"en": "not reported", "es": "no informada"}, "não suportado": {"en": "not supported", "es": "no compatible"}, "não é múltiplo de {0} FPS": {"en": "not a multiple of {0} FPS", "es": "no es múltiplo de {0} FPS"}, "nível": {"en": "level", "es": "nivel"}, "parcial": {"en": "partial", "es": "parcial"}, "perda": {"en": "loss", "es": "pérdida"}, "perda {0}%": {"en": "loss {0}%", "es": "pérdida {0}%"}, "pul": {"en": "skip", "es": "omit"}, "pulados": {"en": "skipped", "es": "saltados"}, "rede": {"en": "network", "es": "red"}, "software (CPU)": {"en": "software (CPU)", "es": "software (CPU)"}, "trav": {"en": "hitch", "es": "tirón"}, "v9: padrões medidos em streams H.264 tipo xCloud. Tudo fica salvo para todos os jogos.": {"en": "v9: defaults measured on xCloud-like H.264 streams. Everything is saved for all games.", "es": "v9: valores medidos en streams H.264 tipo xCloud. Todo se guarda para todos los juegos."}, "vídeo na tela {0}p": {"en": "video on screen {0}p", "es": "vídeo en pantalla {0}p"}, "{0} congelamentos": {"en": "{0} freezes", "es": "{0} congelamientos"}, "{0} de 7 ativos": {"en": "{0} of 7 active", "es": "{0} de 7 activos"}, "{0} descartados": {"en": "{0} dropped", "es": "{0} descartados"}, "{0} ms de {1} ms": {"en": "{0} ms of {1} ms", "es": "{0} ms de {1} ms"}, "{0} trav.": {"en": "{0} stutt.", "es": "{0} tir."}, "≈{0} ms de {1} ms por quadro": {"en": "≈{0} ms of {1} ms per frame", "es": "≈{0} ms de {1} ms por cuadro"}, "FPS no canvas": {"en": "Canvas FPS", "es": "FPS en el canvas"}, "{0} FPS tratados": {"en": "{0} FPS processed", "es": "{0} FPS procesados"}, "fence parcial": {"en": "partial fence", "es": "fence parcial"}, "A fence mede até o fim da etapa anterior ao passe final. O envio ao canvas ocorre depois. A estimativa inclui o tempo na fila da GPU.": {"en": "The fence measures up to the end of the stage before the final pass. Canvas submission comes later. The estimate includes time in the GPU queue.", "es": "La fence mide hasta el fin de la etapa anterior al pase final. El envío al canvas ocurre después. La estimación incluye el tiempo en la cola de la GPU."}};
// UI language (v10.2.4). The pt-BR texts in the code are the keys; src/i18n.json holds their translations
// (embedded by tools/build.py as globalThis.BxI18nStrings). Language, in order: the www.xbox.com/<locale>/ path
// (the logged-in account's market), <html lang> (play.xbox.com URLs carry no locale), then the browser or
// Android language. Languages without a column in i18n.json fall back to English; a missing entry shows pt-BR.
(() => {
 if (globalThis.BxI18n) return;
 const SUPPORTED = ['pt', 'en', 'es'];
 let cached = null;
 // Resolves the UI language code ('pt' | 'en' | 'es'); cached once the page language is known.
 function lang() {
  if (cached) return cached;
  const loc = globalThis.location, root = globalThis.document?.documentElement;
  const path = loc?.hostname === 'www.xbox.com' ? /^\/([a-z]{2})-[a-z]{2,4}(?:\/|$)/i.exec(loc.pathname)?.[1] : null;
  const tag = path || root?.lang || globalThis.navigator?.language || '';
  const code = tag.slice(0, 2).toLowerCase();
  const result = !code ? 'pt' : SUPPORTED.includes(code) ? code : 'en';
  // Before the page sets <html lang>, the browser language is only a guess: kept for this call, not cached.
  if (path || root?.lang || (globalThis.document && globalThis.document.readyState !== 'loading')) cached = result;
  return result;
 }
 // Translates a pt-BR key into the current language and fills {0}..{9} placeholders with args.
 function t(text, ...args) {
  const l = lang(), out = l === 'pt' ? text : globalThis.BxI18nStrings?.[text]?.[l] ?? text;
  return args.length ? out.replace(/\{(\d)\}/g, (m, i) => args[i] ?? m) : out;
 }
 globalThis.BxI18n = {
  t,
  // Current UI language code.
  get lang() { return lang(); },
  // Number separators: English uses 1,234.5; Portuguese and Spanish 1.234,5.
  get decimal() { return lang() === 'en' ? '.' : ','; },
  // Thousands separator for the current language.
  get thousands() { return lang() === 'en' ? ',' : '.'; },
 };
})();

/* Shared GPU video processing engine. GLSL assets are embedded by tools/build.py. */
(() => {
  const t=globalThis.BxI18n?.t||((s,...a)=>s.replace(/\{(\d)\}/g,(m,i)=>a[i]??m));
  // target()/targetPair() use a local t: the message is built out here.
  const incompleteFbo=()=>new Error(t('Framebuffer incompleto'));
  // v9 defaults come from tools/eval (docs/historico/analysis-v9.md): same sharpness as the clean
  // render with the highest fidelity on xCloud-like H.264 streams.
  const defaults = Object.freeze({mode:'filtered',fluidity:'off',capture:'video',adaptive:true,hud:'off',hudPosition:'top-left',smoothing:0,neural:0,cleanup:0,deband:.6,chroma:.75,detail:0,temporal:0,upscale:true,output:'auto',antialias:0,gpuBudget:6,sharpness:2,scaler:'easu',processing:'cas',sharpening:'usm',spatialMode:'selective',lumaSharpen:true,noiseFloor:4,processingMode:'performance',contrast:1,saturation:1,shadows:0,desynchronized:false,renderer:'auto',streamResolution:'1080p',preventDrops:true});
  // Validates raw settings: defaults overridden by each known value that is allowed or in range.
  function normalize(value={}) {
    if(!value || typeof value!=='object')value={};
    const result={...defaults};
    if(['auto','native','1440','2160'].includes(value.output)||/^\d{3,4}$/.test(value.output)&&value.output>=360&&value.output<=2160)result.output=String(value.output);
    if([0,3,6,10].includes(value.gpuBudget))result.gpuBudget=value.gpuBudget;
    if(['original','cas','filtered'].includes(value.mode))result.mode=value.mode;
    if(['usm','cas','rcas','native'].includes(value.sharpening))result.sharpening=value.sharpening;
    if(['easu','sgsr'].includes(value.scaler))result.scaler=value.scaler;
    if(['auto','webgl2','webgpu'].includes(value.renderer))result.renderer=value.renderer;
    // play.xbox.com only (src/play/prelude.js): the resolution asked of the server and the decode-time cap. Read
    // when a stream starts. Default 1080p with the cap: the new site asks 720p, and the server drops 1080p without it.
    if(['auto','1080p','1080p-hq','1440p'].includes(value.streamResolution))result.streamResolution=value.streamResolution;
    if(typeof value.preventDrops==='boolean')result.preventDrops=value.preventDrops;
    if([0,17,33,50].includes(value.smoothing))result.smoothing=value.smoothing;
    if(['off','balanced','max','auto'].includes(value.fluidity))result.fluidity=value.fluidity;
    if(['video','direct'].includes(value.capture))result.capture=value.capture;
    if(['off','compact','full'].includes(value.hud))result.hud=value.hud;
    if(['top-left','top-right','bottom-left','bottom-right'].includes(value.hudPosition))result.hudPosition=value.hudPosition;
    if(['selective','legacy'].includes(value.spatialMode))result.spatialMode=value.spatialMode;
    if(['cas','usm'].includes(value.processing))result.processing=value.processing;
    if(['performance','quality'].includes(value.processingMode))result.processingMode=value.processingMode;
    if(typeof value.upscale==='boolean')result.upscale=value.upscale;
    if(typeof value.lumaSharpen==='boolean')result.lumaSharpen=value.lumaSharpen;
    if(typeof value.adaptive==='boolean')result.adaptive=value.adaptive;
    // Low-latency canvas (Spec 3 item 11): only an explicit true; it applies when the next canvas is created.
    if(value.desynchronized===true)result.desynchronized=true;
    for(const [key,min,max] of [['neural',0,1],['antialias',0,1],['sharpness',0,10],['cleanup',0,1],['deband',0,1],['chroma',0,1],['detail',0,1],['temporal',0,1],['contrast',.8,1.2],['noiseFloor',0,8],['saturation',0,1.3],['shadows',0,1]])
      if(typeof value[key]==='number'&&Number.isFinite(value[key]))result[key]=Math.min(max,Math.max(min,value[key]));
    return result;
  }
  // Monotonic clock for the measurement's events and compile times (Date.now where performance is absent: node tests).
  const clock=typeof performance!=='undefined'?()=>performance.now():()=>Date.now();
  // Audit 10.2.4 E1: frames a renderer may have on the GPU before the next one is skipped instead of queued, and the
  // age after which a frame stops counting (a fence or queue wait that never settles must not freeze the picture).
  const MAX_IN_FLIGHT=2,FLIGHT_TIMEOUT_MS=250;
  // True when the previous temporal frame has the same size and is newer by under 0.25 s (history reusable).
  function historyValid(previous,time,w,h){return !!previous && previous.w===w && previous.h===h && time>previous.time && time-previous.time<.25;}
  // Auto renders at the height the video occupies on screen in physical pixels, so
  // FSR and sharpening happen at final size instead of the compositor's bilinear
  // stretch (e.g. 1080p stream on a 1220-1280 px phone panel). Never above 2160p or
  // the display (an HDMI 1080p signal stays native); steps of 8 px avoid churn.
  function resolveOutput(output,displayHeight,sourceHeight){
    if(output!=='auto')return output;
    const height=Math.min(2160,Math.floor(displayHeight/8)*8);
    return height>sourceHeight*1.04?String(height):'native';
  }
  // SGSR 1 (Spec 3 item 5) parameters from the Nitidez slider. Measured on compressed video
  // (docs/historico/spec2-estudo.md, Ganho visual): edge threshold 20/255 and strength 1.0 at the default
  // sharpness 2. The slope matches the edge energy of USM: SGSR 1.0/1.5 give 1.08/1.31 against USM
  // 2/3 at 1.04/1.26, so strength = 0.2 + 0.4 x sharpness (3 -> 1.4, 4.5 -> 2.0, the upstream value).
  // Sharpness 0 skips the edge step (threshold above any vote): plain bilinear scaling, no sharpening.
  function sgsrParams(sharpness){return sharpness>0?{sharp:.2+.4*sharpness,threshold:20/255}:{sharp:1,threshold:4};}
  // Output size for an output setting ('native' or a height): height from the setting, width keeps the aspect.
  function outputSize(w,h,output){const height=/^\d+$/.test(output)?Number(output):h;return {width:Math.round(w*height/h),height};}
  // ondegrade(reason, revision, step): set by the engines to date each reduction in the measurement (an event).
  // Audit C02: cuts[] keeps every reduction of this budget, in order ({step, reason, revision, at: ms of the clock,
  // source: 'timer' or 'cadence'}); reason is only the last one. A cut lasts until the budget is reset (a change of
  // the image settings, Restaurar, a new GPU limit or api.restoreBudget()): there is no automatic recovery.
  function createBudget(){return {limitMs:3,values:[],p95:null,cadenceOver:0,fenceOver:0,over:0,temporalAllowed:true,neuralAllowed:true,debandScale:1,debandTaps:4,antialiasAllowed:true,cleanupAllowed:true,enhanceAllowed:true,outputCap:Infinity,settings:defaults,sourceHeight:1080,revision:0,reason:'',cuts:[],ondegrade:null,
  // Stores the normalized settings and the source video height the budget decisions refer to.
  configure(settings,height){this.settings=normalize(settings);this.sourceHeight=height;},
  // Output setting after the budget's output cap: 'native' when the capped height does not exceed the source.
  outputFor(settings){
    if(settings.mode!=='filtered'||settings.gpuBudget===0||settings.output==='native'||this.outputCap===Infinity)return settings.output;
    const height=Math.min(Number(settings.output),this.outputCap);
    return height<=this.sourceHeight?'native':String(height);
  },degrade(source='timer'){
    const s=this.settings;let step;
    if(this.limitMs===0)return;
    if(s.temporal>0&&this.temporalAllowed){this.temporalAllowed=false;step='temporal';
      // Audit C03: with temporal off the AA moves into the spatial pass (fused), which is not the same operator.
      this.reason=s.antialias>0&&this.antialiasAllowed?t('Temporal desligado para preservar fluidez (antialiasing passa ao passe espacial)'):t('Temporal desligado para preservar fluidez');}
    else if(s.output!=='native'&&Math.min(Number(s.output),this.outputCap)>this.sourceHeight){
      this.outputCap=Math.min(Number(s.output),this.outputCap)>1440&&this.sourceHeight<1440?1440:this.sourceHeight;step='output';
      this.reason=t('Saída reduzida para {0} para preservar fluidez',this.outputCap===this.sourceHeight?t('nativa'):this.outputCap+'p');
    }
    else if(s.antialias>0&&this.antialiasAllowed){this.antialiasAllowed=false;step='antialias';this.reason=t('Antialiasing desligado para preservar fluidez');}
    else if(s.neural>0&&this.neuralAllowed){this.neuralAllowed=false;step='neural';this.reason=t('Reconstrução neural desligada para preservar fluidez');}
    else if(s.deband>0&&this.debandScale>0){this.debandScale=Math.max(0,this.debandScale-.5);this.debandTaps=this.debandScale>0?2:0;step='deband';this.reason=t('Degradês reduzidos para preservar fluidez');}
    else if(s.cleanup>0&&this.cleanupAllowed){this.cleanupAllowed=false;step='cleanup';this.reason=t('Limpeza desligada para preservar fluidez');}
    else if((s.detail>0||s.chroma>0)&&this.enhanceAllowed){this.enhanceAllowed=false;step='enhance';this.reason=t('Detalhe e cor desligados para preservar fluidez');}
    else return;
    // Do not let timings from a more expensive pipeline trigger the next reduction.
    this.values=[];this.over=0;this.cadenceOver=0;this.revision++;
    this.cuts.push({step,reason:this.reason,revision:this.revision,at:clock(),source});
    this.ondegrade?.(this.reason,this.revision,step);
  },
  // What the budget has turned off or reduced for these settings, by filter (audit C02): what the panel, the
  // HUD warnings and the export show next to the values asked for.
  cutState(settings=this.settings){const s=settings;return {temporal:s.temporal>0&&!this.temporalAllowed,antialias:s.antialias>0&&!this.antialiasAllowed,
    neural:s.neural>0&&!this.neuralAllowed,deband:s.deband>0&&this.debandScale<1,cleanup:s.cleanup>0&&!this.cleanupAllowed,enhance:(s.detail>0||s.chroma>0)&&!this.enhanceAllowed,
    output:this.outputCap===Infinity?null:this.outputCap};},
  // Counts windows with frames shown below ratio x reference; three in a row trigger degrade('cadence').
  cadence(reference,current,ratio=.95){
    if(this.limitMs===0)return;
    if(!Number.isFinite(reference)||reference<=0||!Number.isFinite(current))return;
    this.cadenceOver=current<reference*ratio?this.cadenceOver+1:0;
    if(this.cadenceOver>=3){this.degrade('cadence');this.cadenceOver=0;}
  },fenceTrend(p50,reference){
    // Early warning only (docs/historico/spec2-estudo.md 10.4, an inference): the fence p50 above 1.5 frame
    // intervals for 3 windows in a row. It never reduces the treatment: the fence includes queued work,
    // so it is an upper bound, and the GPU occupancy, not milliseconds, is what the study validated.
    if(!Number.isFinite(p50)||!Number.isFinite(reference)||reference<=0){this.fenceOver=0;return false;}
    this.fenceOver=p50>1.5*1000/reference?this.fenceOver+1:0;
    return this.fenceOver>=3;
  },sample(ms,mode='filtered'){
    if(mode!=='filtered')return;
    if(!Number.isFinite(ms)||ms<0)return;
    this.values.push(ms);if(this.values.length>60)this.values.shift();
    const sorted=[...this.values].sort((a,b)=>a-b);this.p95=sorted[Math.ceil(sorted.length*.95)-1];
    if(this.values.length<60)return;
    this.over=this.limitMs>0&&this.p95>this.limitMs?this.over+1:0;
    if(this.over>=30){this.degrade();this.over=0;}
  }};}
  // Reference for the cadence adaptation without GPU timers: the frames the decoder delivers right now,
  // under Better xCloud's FPS limit. It follows the game (about 60 FPS in menus, 30 in a match) and falls
  // with the network, so a stream problem never reads as GPU overload. Under 10 FPS it is a stall: no reference.
  function liveCadence(received,limit){if(!Number.isFinite(received)||received<10)return null;return limit>0?Math.min(received,limit):received;}
  // Fraction of the live rate the frames shown must stay above, per path and target rate (Spec 3 item 6).
  // Direct capture shows every decoded frame: 5%. The <video> element skips frames that arrive together
  // without any GPU overload: 0.1% at 30 FPS on the Poco F7 (10% kept), but 5-17% of 60 FPS shown at
  // 60, with the GPU at 3.7% (bare video, 49.7 FPS) as well as at 88% (docs/medicoes/spec2 poco-base,
  // poco-fps, poco-candidatos, poco-longa60; a file clip, not WebRTC). There 20%: above the worst loss
  // without overload, while a sustained 30% fall still reduces.
  // 45 FPS splits the two targets (the live rate is about 30 or 60, lower only on a weak network).
  function cadenceMargin(direct,reference){return direct?.95:reference>45?.8:.9;}
  // Measurement recorder: per-configuration segments (GPU times, intervals, frame tickets), events, timeline, report().
  function createDiagnostics(){
    // One segment per distinct configuration: returning to an earlier one (e.g. the adaptive QP level)
    // continues its segment, with time counted only while it is current. Besides the GPU time, each
    // segment keeps the intervals between frames shown (display), reaching the treatment (arrival) and
    // captured by the server (server), the Fluidez wait per frame, its drops and the frames the <video>
    // element skipped; the report adds a per-second stream timeline, so pacing can be read from the
    // file, not only the average FPS.
    // Audit 3.5: each segment also counts the pass sequences it ran (passes), names its last pass (final) and
    // keeps the main-thread cost (cpu), how late the processing ended against the frame's expected display time
    // (late) and the receive-to-presentation latency (pipeline); events[] dates compilations, allocations and switches.
    // Audit C09: each rendered frame gets a ticket (id, its segment) that travels with its pacer slot. present() and a
    // discarded slot close it, so the frames shown, the last passes actually run and the display/wait intervals are
    // counted in the segment of the frame on screen, not in the one being rendered. frames[] keeps one compact row per
    // frame ([id, segment index, rendered at, presented at or null, state 'p' presented / 'd' discarded / 'r' pending],
    // times in ms since the start) up to FRAME_LIMIT.
    // Audit C10: 'treated' is the receive time of a frame to the submission of its treated image to the canvas (the
    // present() call, or the end of the draw without Fluidez): what the treatment adds, measured per frame, not a sum.
    // It is not the time to the screen (compositor and scanout) nor the input lag (controller to photon).
    let recording=false,segments=[],byKey=new Map(),current=null,gpuCount=0,raw={frame:0,cost:0},disjoints=0,started=null,startedAt=0,ended=null,stopReason=null,metadata={},timeline=[],timelineCut=false,events=[],eventsCut=false,frameRows=[],frameCut=false,frameId=0;
    const GPU_LIMIT=120000,RAW_LIMIT=300000,TIMELINE_LIMIT=3600,EVENT_LIMIT=500,FRAME_LIMIT=20000,INTERVALS=['display','arrival','server','wait','cpu','late','pipeline','treated'],HITCHES=['display','arrival','server'],COST=['cpu','late','pipeline','treated'];
    // Milliseconds since the measurement start on the monotonic clock, rounded to 0.1 ms.
    const since=t=>Math.round((t-startedAt)*10)/10;
    // Value at quantile p of an ascending-sorted array (null when empty); round: 2 decimals.
    const percentile=(a,p)=>a.length?a[Math.ceil(a.length*p)-1]:null,round=v=>Math.round(v*100)/100;
    // Interval series: count, mean, deviation and maximum are exact and percentiles come from 0.1 ms bins,
    // so the summary covers the whole segment however long; only the raw samples stop at RAW_LIMIT per pool
    // (samplesTruncated). Two pools: the frame intervals (display/arrival/server/wait, as in schema 2) and the
    // per-frame costs (cpu/late/pipeline), so the new series do not shorten the raw record of the old ones.
    const series=pool=>({pool,n:0,sum:0,sq:0,max:null,bins:new Map(),samples:[],cut:false});
    // Adds a sample to an interval series: exact count/sum/squares/max, a 0.1 ms bin and the raw sample up to RAW_LIMIT.
    function push(x,v){x.n++;x.sum+=v;x.sq+=v*v;if(x.max===null||v>x.max)x.max=v;const b=Math.round(v*10);x.bins.set(b,(x.bins.get(b)||0)+1);
      if(raw[x.pool]<RAW_LIMIT){x.samples.push(round(v));raw[x.pool]++;}else x.cut=true;}
    // Hitches (display/arrival/server): intervals over 1.5x the median, i.e. a frame shown late. Not for waits.
    function summary(x,hitches=true){
      if(!x.n)return {count:0,meanMs:null,p50:null,p95:null,p99:null,maxMs:null,deviationMs:null,hitches:hitches?0:null,samplesMs:[],samplesTruncated:false};
      const bins=[...x.bins].sort((a,b)=>a[0]-b[0]),mean=x.sum/x.n;
      const at=p=>{const rank=Math.ceil(x.n*p);let acc=0;for(const [b,c] of bins){acc+=c;if(acc>=rank)return b/10;}return bins[bins.length-1][0]/10;};
      const median=at(.5);
      return {count:x.n,meanMs:mean,p50:median,p95:at(.95),p99:at(.99),maxMs:x.max,deviationMs:Math.sqrt(Math.max(0,x.sq/x.n-mean*mean)),
        hitches:hitches?bins.reduce((a,[b,c])=>b/10>median*1.5?a+c:a,0):null,samplesMs:x.samples,samplesTruncated:x.cut};}
    return {
      // Whether a measurement is recording; startedAt: its Date.now() start.
      get active(){return recording;},get startedAt(){return started;},
      // Starts a new measurement: clears every segment, series, event and frame row and keeps meta as metadata.
      start(meta={}){recording=true;segments=[];byKey=new Map();current=null;gpuCount=0;raw={frame:0,cost:0};disjoints=0;started=Date.now();startedAt=clock();ended=null;stopReason=null;metadata=meta;timeline=[];timelineCut=false;events=[];eventsCut=false;frameRows=[];frameCut=false;frameId=0;},
      // Ends the recording, keeping the data; reason is reported as stopReason.
      stop(reason=null){if(!recording)return;recording=false;ended=Date.now();stopReason=reason;},
      // Segment for this frame's config (JSON key), created or resumed; null when not recording or past 256 configs.
      frame(config,time){if(!recording)return null;const key=JSON.stringify(config);
        if(current?.key!==key){if(current)current.activeMs+=current.last-current.since;
          let segment=byKey.get(key);
          if(!segment){if(segments.length>=256){this.stop('limite de 256 configurações');return null;}
            segment={key,config,frames:0,visits:0,activeMs:0,since:time,last:time,dropped:0,skipped:0,busy:0,gpu:[],gpuMethod:null,passes:new Map(),final:null,finalScheduled:0,finalExecuted:0,presented:0,discarded:0,repeated:0};for(const k of INTERVALS)segment[k]=series(COST.includes(k)?'cost':'frame');segments.push(segment);byKey.set(key,segment);}
          segment.visits++;segment.since=segment.last=time;current=segment;}
        current.frames++;current.last=time;return current;
      },
      // The passes a frame ran, in order ('upload,spatial@mediump.0.1.4.1.0.0.1.1,casFiltered#1'): one counter
      // per distinct sequence inside the segment (the generic 'spatial' while a variant compiles counts apart),
      // plus the last pass and its filterId. Never splits a segment.
      passes(segment,sequence,final=null){if(!segment||!segments.includes(segment))return;segment.passes.set(sequence,(segment.passes.get(sequence)||0)+1);
        if(final)segment.final={name:final.name,filterId:final.filterId??null};},
      // Dated events (t in seconds since the start): variant compilation, target allocation, degrade, renderer,
      // Fluidez/capture and canvas size changes. At most EVENT_LIMIT; eventsTruncated marks the cut.
      event(type,data){if(!recording)return;if(events.length>=EVENT_LIMIT){eventsCut=true;return;}const row={t:Math.round((clock()-startedAt)*10)/10000,type};
        for(const k in data){const v=data[k];row[k]=typeof v==='number'?(Number.isFinite(v)?round(v):null):v??null;}events.push(row);},
      // method: how the engine timed the frame ('timer', 'timestamp' or 'fence'); kept per segment, so
      // the report says what each gpu series is (audit R9: a fence is an upper bound, not GPU time).
      sample(segment,ms,method=null,fenceScope=null){if(!segment||!segments.includes(segment)||!Number.isFinite(ms)||ms<0)return;
        if(gpuCount>=GPU_LIMIT)return;segment.gpu.push(ms);gpuCount++;if(method)segment.gpuMethod=method;
        if(fenceScope)segment.fenceScope=segment.fenceScope&&segment.fenceScope!==fenceScope?'mixed':fenceScope;
      },
      // A rendered frame (audit C09). deferred: its last pass waits for present(); presented: it went straight to the
      // canvas. Returns the ticket that present()/discard close, or null outside a measurement.
      rendered(segment,deferred,presented,time=clock()){if(!recording||!segment||!segments.includes(segment))return null;
        const ticket={id:++frameId,segment,deferred,presented:false,row:null};
        if(frameRows.length<FRAME_LIMIT){ticket.row=[ticket.id,segments.indexOf(segment),since(time),null,'r'];frameRows.push(ticket.row);}else frameCut=true;
        if(deferred)segment.finalScheduled++;else segment.finalExecuted++;
        if(presented)this.presented(ticket,time,false);return ticket;},
      // The frame of this ticket reached the canvas; finalRan: its deferred last pass ran now. A second present of
      // the same frame (a redraw) only counts as repeated.
      presented(ticket,time=clock(),finalRan=true){if(!recording||!ticket||!segments.includes(ticket.segment))return;const s=ticket.segment;
        if(ticket.presented){s.repeated++;return;}ticket.presented=true;s.presented++;if(finalRan&&ticket.deferred)s.finalExecuted++;
        if(ticket.row){ticket.row[3]=since(time);ticket.row[4]='p';}},
      // A slot left the pacer without being shown: its last pass never ran.
      discarded(ticket){if(!recording||!ticket||ticket.presented||ticket.discarded||!segments.includes(ticket.segment))return;ticket.discarded=true;ticket.segment.discarded++;if(ticket.row)ticket.row[4]='d';},
      // Interval (ms) of the configuration being rendered, or of the given segment (the frame presented, audit C09):
      // 'display', 'arrival', 'server' or 'wait'. 'cpu' (main-thread time of the frame), 'late' (end of the CPU
      // processing minus the <video> frame's expected display time: 0 = same vsync, one interval = one vsync late;
      // negative only if it ended before; with Fluidez the last pass still runs later), 'pipeline' (the <video>
      // element's presentation minus receive time: delivery of the untreated video to the compositor) and 'treated'
      // (receive to the submission of the treated frame) are only fed while a measurement is active.
      interval(kind,ms,segment=null){const target=segment&&segments.includes(segment)?segment:current;
        if(!recording||!target||!INTERVALS.includes(kind)||!Number.isFinite(ms)||ms<0&&kind!=='late')return;push(target[kind],ms);},
      // Adds n frames dropped by the pacer to the current segment.
      dropped(n){if(recording&&current&&n>0)current.dropped+=n;},
      // Adds n frames left untreated because the GPU still had MAX_IN_FLIGHT frames (audit 10.2.4 E1).
      busy(n){if(recording&&current&&n>0)current.busy+=n;},
      // Adds n frames skipped by the <video> element to the current segment.
      skipped(n){if(recording&&current&&n>0)current.skipped+=n;},
      // One row per second of stream telemetry, t in seconds since the start; at most an hour.
      timeline(entry){if(!recording)return;if(timeline.length>=TIMELINE_LIMIT){timelineCut=true;return;}const row={t:round((Date.now()-started)/1000)};
        for(const [k,v] of Object.entries(entry))row[k]=typeof v==='number'?(Number.isFinite(v)?(k==='bitsPerPixel'?Math.round(v*1e4)/1e4:round(v)):null):v??null;timeline.push(row);},
      // Merges meta into the report metadata while recording.
      annotate(meta){if(recording)Object.assign(metadata,meta);},
      // Counts a GPU disjoint event (the pending timer queries were discarded).
      disjoint(){if(recording)disjoints++;},
      // Measurement report (schema 4): limits, frame rows, per-segment summaries, timeline and events.
      report(){return {schema:4,version:'10.2.4',build:globalThis.BxBuild??null,started,ended,stopReason,recording,metadata,disjoints,
        sampleLimit:{gpu:GPU_LIMIT,intervals:RAW_LIMIT,timeline:TIMELINE_LIMIT,events:EVENT_LIMIT,frames:FRAME_LIMIT},truncated:gpuCount>=GPU_LIMIT||raw.frame>=RAW_LIMIT||raw.cost>=RAW_LIMIT||timelineCut||eventsCut||frameCut||segments.length>=256,eventsTruncated:eventsCut,
        // Schema 4 (audit C09): frames = [id, segment, renderedMs, presentedMs, state]; passes[] lists the sequences
        // as scheduled (a deferred last pass is marked @present); presentation says how many of them ran.
        frames:{columns:['id','segment','renderedMs','presentedMs','state'],rows:frameRows,truncated:frameCut},
        segments:segments.map(segment=>{const {config,frames,visits,gpu,dropped,skipped}=segment,durationMs=segment.activeMs+(segment===current?segment.last-segment.since:0);
          const sorted=[...gpu].sort((a,b)=>a-b),row={config,frames,durationMs,drawFps:durationMs>0?(frames-visits)*1000/durationMs:null,pacerDropped:dropped,videoSkipped:skipped,gpuBusySkipped:segment.busy,
            passes:[...segment.passes].sort((a,b)=>b[1]-a[1]).map(([sequence,count])=>({sequence,frames:count})),final:segment.final,
            presentation:{finalScheduled:segment.finalScheduled,finalExecuted:segment.finalExecuted,presented:segment.presented,discarded:segment.discarded,repeated:segment.repeated},
            gpu:{method:segment.gpuMethod,fenceScope:segment.fenceScope??null,count:gpu.length,p50:percentile(sorted,.5),p95:percentile(sorted,.95),p99:percentile(sorted,.99),samplesMs:[...gpu]}};
          for(const k of INTERVALS)row[k]=summary(segment[k],HITCHES.includes(k));return row;}),
        timeline,events};}
    };
  }
  // getStats with the real values: on play.xbox.com the site's getStats may have its decoding time capped
  // (BxPlayStream, src/play/prelude.js); our telemetry and measurements always read the native one.
  function readStats(target){return typeof BxPlayStream!=='undefined'&&BxPlayStream?.realStats?BxPlayStream.realStats(target):target.getStats();}
  // Snapshot of the <video> size and playback quality plus the peer's inbound-rtp video rows with codec.
  async function captureVideoStats(video,peer){
    const quality=video?.getVideoPlaybackQuality?.();
    const result={time:Date.now(),video:video?{width:video.videoWidth,height:video.videoHeight,currentTime:video.currentTime,totalVideoFrames:quality?.totalVideoFrames??null,droppedVideoFrames:quality?.droppedVideoFrames??null}:null,rtc:[]};
    if(peer?.getStats)try{const stats=await readStats(peer);stats.forEach(item=>{
      if(item.type!=='inbound-rtp'||item.kind!=='video')return;
      const row={};for(const key of ['id','timestamp','ssrc','decoderImplementation','powerEfficientDecoder','framesDecoded','framesPerSecond','framesDropped','framesReceived','totalDecodeTime','jitterBufferDelay','jitterBufferEmittedCount','freezeCount','totalFreezesDuration','bytesReceived','packetsReceived','packetsLost','jitter'])row[key]=item[key]??null;
      const codec=stats.get(item.codecId);row.codec=codec?{mimeType:codec.mimeType,sdpFmtpLine:codec.sdpFmtpLine,h264Profile:h264Profile(codec.sdpFmtpLine)}:null;result.rtc.push(row);
    });}catch{result.rtcUnavailable=true;}return result;
  }
  // Decoder summary from two inbound-rtp video snapshots: DT as in Better xCloud's stats bar
  // (decode time per frame) plus hardware/software when the browser exposes it. Chrome may hide
  // decoderImplementation/powerEfficientDecoder for privacy; then the kind is 'unknown'.
  // H.264 profile from profile-level-id (first byte, profile_idc): 42 Baseline, 4d Main, 64 High.
  function h264Profile(fmtp){
    const id=/profile-level-id=([0-9a-f]{2})/i.exec(fmtp||'')?.[1]?.toLowerCase();
    return {'42':'Baseline','4d':'Main','58':'Extended','64':'High'}[id]||null;
  }
  // Video pipeline summary from two inbound-rtp snapshots: DT as in Better xCloud's stats bar
  // (decode time per frame), jitter buffer delay per emitted frame, received FPS, plus
  // hardware/software when the browser exposes it (Chrome may hide it; then 'unknown').
  function decoderSummary(previous,current){
    if(!current)return null;
    const frames=previous?current.framesDecoded-previous.framesDecoded:0;
    const dt=frames>0?(current.totalDecodeTime-previous.totalDecodeTime)/frames*1000:null;
    const emitted=previous?current.jitterBufferEmittedCount-previous.jitterBufferEmittedCount:0;
    const jitter=emitted>0?(current.jitterBufferDelay-previous.jitterBufferDelay)/emitted*1000:null;
    const kind=current.powerEfficientDecoder===true?'hardware':current.powerEfficientDecoder===false?'software':'unknown';
    return {kind,implementation:current.decoderImplementation||null,dtMs:Number.isFinite(dt)?dt:null,jitterMs:Number.isFinite(jitter)?jitter:null,
      fps:Number.isFinite(current.framesPerSecond)?current.framesPerSecond:null,codec:current.codec||null};
  }
  // Frame pacing from the arrival times (ms) of new frames: mean interval, deviation, p95 and
  // "hitches" (intervals over 1.5x the median, i.e. a frame shown late). 30 FPS ideal: 33.3 ms, 0 hitches.
  function frameStats(times){
    const d=[];for(let i=1;i<times.length;i++)d.push(times[i]-times[i-1]);
    return intervalStats(d);
  }
  // Gaps store the number of unobserved source intervals. Require at least 75% coverage of
  // the current two-second window so Auto does not act on a small, unrepresentative subset.
  function serverCadenceStats(samples,now){
    const intervals=[];let expected=0;
    for(const [at,delta,count] of samples){
      if(now-at>2000)continue;
      expected+=count;
      if(delta!==null)intervals.push(delta);
    }
    return intervals.length>=.75*expected?intervalStats(intervals):null;
  }
  // Mean, deviation, p95 and hitches (> 1.5x median) of frame intervals in ms; null under 3 samples.
  function intervalStats(d){
    if(d.length<3)return null;
    const sorted=[...d].sort((a,b)=>a-b),median=sorted[Math.floor(sorted.length/2)],mean=d.reduce((a,b)=>a+b,0)/d.length;
    const deviation=Math.sqrt(d.reduce((a,b)=>a+(b-mean)**2,0)/d.length);
    return {meanMs:mean,deviationMs:deviation,p95Ms:sorted[Math.ceil(sorted.length*.95)-1],hitches:d.filter(v=>v>median*1.5).length,frames:d.length};
  }
  // Requested WebRTC buffering target (ms), not a guarantee of actual delay.
  // The browser may clamp or gradually apply it; null restores its own policy.
  function applySmoothing(peer,ms){
    const result={requestedMs:ms,receivers:0,supported:0,applied:0,failed:0,state:'waiting'};
    if(!peer?.getReceivers)return result;
    for(const r of peer.getReceivers()){
      if(r.track?.kind!=='video')continue;
      result.receivers++;
      const key='jitterBufferTarget' in r?'jitterBufferTarget':'playoutDelayHint' in r?'playoutDelayHint':null;
      if(!key)continue;
      result.supported++;
      try{
        const value=ms>0?(key==='playoutDelayHint'?ms/1000:ms):null;
        if(r[key]!==value)r[key]=value;
        if(r[key]===value)result.applied++;else result.failed++;
      }catch{result.failed++;}
    }
    result.state=!result.receivers?'waiting':!result.supported?'unsupported':result.applied===result.receivers?'requested':result.applied?'partial':'error';
    return result;
  }
  // RTP video timestamps are 90 kHz, 32-bit: unwrap to a monotonic millisecond clock.
  function createRtpClock(){let last=null,ms=0;return v=>{if(!Number.isFinite(v))return null;if(last===null){last=v;return ms;}
    let d=(v-last)>>>0;if(d>0x80000000)d-=0x100000000;last=v;ms+=d/90;return ms;};}
  // Frame pacer ("Fluidez"): frames are processed on arrival and shown on a steady clock instead of
  // the moment they arrive, delayed like a jitter buffer by the recent network transit.
  // balanced: the clock is the server capture time (RTP), keeping the game's own cadence; max: an
  // ideal 30/60 FPS grid that follows the capture clock's drift but not its jitter, also evening out
  // an irregular game/server cadence. Without RTP times, both use the grid on arrival times.
  // Fluidez Auto: Equilibrada while the server cadence is steady, Máxima while it is irregular. Same limits as the panel's
  // server grade: deviation of the server interval above 18% of its mean for 2 s switches to Máxima; at or below 8% for
  // 10 s switches back. The server clock does not depend on the pacer, so the switch cannot feed itself.
  function createAutoFluidity({up=2000,down=10000}={}){let mode='balanced',since=null;
    return {get mode(){return mode;},update(deviationMs,meanMs,now){
      if(!Number.isFinite(deviationMs)||!(meanMs>0)){since=null;return mode;}
      const leave=mode==='balanced'?deviationMs>.18*meanMs:deviationMs<=.08*meanMs;
      if(!leave){since=null;return mode;}
      since??=now;
      if(now-since>=(mode==='balanced'?up:down)){mode=mode==='balanced'?'max':'balanced';since=null;}
      return mode;}};}
  // Fluidez frame pacer (balanced or max): add() queues frames, tick(now) returns the one to show.
  function createPacer(mode='balanced',{minDelay=3,lead=4,maxQueue=2}={}){
    const queue=[],deltas=[],transits=[];let lastP=null,lastRef=null,clock=null,grid=null,offset=null,cadence=null,dropped=0,extra=null;
    // Cadence: median of recent intervals, so missing source frames (a 2x interval) do not stretch it,
    // snapped to exact 30/60 FPS when close. A mean of 34 ms (30 FPS, 2% missing) drifted the grid.
    function updateCadence(d){if(d>2&&d<200){deltas.push(d);if(deltas.length>30)deltas.shift();}
      if(deltas.length>=5){const m=[...deltas].sort((a,b)=>a-b)[deltas.length>>1];cadence=Math.abs(m-1000/30)<2?1000/30:Math.abs(m-1000/60)<1?1000/60:m;}}
    // Sets f.p, the frame's display time, from its clock (RTP, frame or arrival) plus the transit delay.
    function schedule(f){
      // Clocks: 'rtp' (rVFC RTP times, from 0), 'frame' (VideoFrame times, monotonic since boot) or
      // 'arrival'. A change of clock, or a jump of more than a second (stall, RTP restart), restarts the
      // clock-relative state; lastP keeps the display order.
      const kind=f.rtp==null?'arrival':f.clock||'rtp',ref=f.rtp??f.arrival;
      if(kind!==clock||lastRef!==null&&(ref<lastRef||ref-lastRef>1000)){clock=kind;lastRef=grid=offset=null;transits.length=0;}
      const interval=lastRef===null?null:ref-lastRef;if(interval!==null)updateCadence(interval);lastRef=ref;
      let base=null,p;
      if(mode==='balanced'&&kind!=='arrival')base=ref;
      else if(cadence){
        // Whole periods since the last slot: a missing source frame holds the previous one for exactly
        // two. Following the clock by 5% per frame absorbs drift and filters jitter.
        const next=grid===null?ref:grid+cadence*Math.max(1,Math.round((ref-grid)/cadence));
        base=grid=next+.05*(ref-next);
      }
      if(base!==null){
        // Like a jitter buffer: delay = recent transit (arrival - clock) + margin, its 95th percentile
        // (balanced) or the latest of the last 3 s (max: no frame misses its slot). It rises at once
        // (a later slot only shows the frame late) and falls 0.25 ms per frame once late frames leave
        // the window, so the slots stay steady instead of following each sample.
        transits.push(f.arrival-base);if(transits.length>90)transits.shift();
        const sorted=[...transits].sort((a,b)=>a-b),target=sorted[Math.min(sorted.length-1,Math.floor(sorted.length*(mode==='max'?1:.95)))]+minDelay;
        offset=offset===null||target>offset?target:Math.max(target,offset-.25);p=base+offset;
      }else p=f.arrival+minDelay;
      if(p<f.arrival)p=f.arrival;
      // Never let the schedule fall behind real time by more than about a frame and a half.
      if(cadence&&p-f.arrival>cadence*1.5)p=f.arrival+minDelay;
      if(lastP!==null&&p<lastP)p=lastP;
      f.p=p;lastP=p;
    }
    return {
      mode,
      // Frames in the queue; the other getters: queue copy, dropped count, smoothed extra delay and cadence (ms).
      get queued(){return queue.length;},get pending(){return queue.slice();},get dropped(){return dropped;},get extraDelayMs(){return extra;},get cadenceMs(){return cadence;},
      // Queues a frame; past maxQueue+1 the oldest are dropped and counted.
      add(frame){queue.push(frame);while(queue.length>maxQueue+1){queue.shift();dropped++;}return frame;},
      // Gives an RTP time to the newest queued frame with neither RTP time nor schedule; false if none.
      attach(rtp){for(let i=queue.length-1;i>=0;i--)if(queue[i].rtp==null&&queue[i].p==null){queue[i].rtp=rtp;return true;}return false;},
      // Returns the frame to show at this display refresh (or null to keep the current one).
      tick(now){
        for(const f of queue)if(f.p==null)schedule(f);
        let pick=-1;for(let i=0;i<queue.length;i++)if(queue[i].p<=now+lead)pick=i;
        if(pick<0)return null;
        // Several due at this refresh (captured closer together than a refresh, or after a stall): the newest
        // waits for the next refresh instead of replacing the one before it. Dropping that one also left a
        // hole right after it (Poco F7 at 60 Hz: 8.9% of the frames dropped, display p95 33 ms).
        if(pick>0)pick--;
        if(pick>0)dropped+=pick;
        const f=queue.splice(0,pick+1).pop();f.shown=now;
        const delay=now-f.arrival;extra=extra===null?delay:extra*.9+delay*.1;
        return f;
      },
      // Empties the queue and forgets cadence, clocks, delays and the drop count.
      reset(){queue.length=0;deltas.length=0;transits.length=0;lastP=lastRef=clock=grid=offset=cadence=extra=null;dropped=0;}
    };
  }
  // Stream quality between two inbound-rtp video snapshots (getStats, ms timestamps): received bitrate,
  // packet loss and the mean H.264 QP per decoded frame (lower = less compression, 0-51).
  function streamSummary(previous,current){
    if(!current)return null;
    const seconds=previous?(current.timestamp-previous.timestamp)/1000:0,delta=k=>previous&&Number.isFinite(current[k])&&Number.isFinite(previous[k])?current[k]-previous[k]:null;
    const bytes=delta('bytesReceived'),lost=delta('packetsLost'),received=delta('packetsReceived'),qp=delta('qpSum'),frames=delta('framesDecoded');
    return {bitrateMbps:seconds>0&&bytes>=0?bytes*8/seconds/1e6:null,lossPct:lost!==null&&received!==null&&lost+received>0?Math.max(0,lost)*100/(lost+received):null,
      qp:qp!==null&&frames>0?qp/frames:null,frames,framesDropped:delta('framesDropped'),freezes:delta('freezeCount'),
      width:Number.isFinite(current.frameWidth)?current.frameWidth:null,height:Number.isFinite(current.frameHeight)?current.frameHeight:null,
      // Encoded bits per pixel of each frame: the compression estimate when the browser reports no QP.
      bitsPerPixel:bytes!==null&&bytes>=0&&frames>0&&current.frameWidth>0&&current.frameHeight>0?bytes*8/(frames*current.frameWidth*current.frameHeight):null};
  }
  // Without the decoder's QP (the Android WebView reports no qpSum), the bits per pixel stand in for it:
  // 0.12 bit/pixel (15 Mb/s at 1080p60, the middle of the v9 calibration streams) is the neutral QP 28,
  // and each doubling 4 QP less. H.264 needs about 6 QP per doubling; the gentler slope keeps an
  // estimate that cannot see the scene content closer to neutral.
  function qpFromBitsPerPixel(bpp){if(!(bpp>0)||!Number.isFinite(bpp))return null;return Math.min(51,Math.max(0,28-4*Math.log2(bpp/.12)));}
  // Compression-adaptive treatment: like a codec's deblocking filter, cleanup and debanding follow the
  // quantizer. Level 0 (QP <= 20, clean stream) to 1 (QP >= 36, heavy compression), in steps of 0.1;
  // QP 28 is neutral (all scales 1), so typical streams keep the measured v9 strengths.
  function compressionLevel(qp){if(!Number.isFinite(qp))return null;const t=Math.min(1,Math.max(0,(qp-20)/16));return Math.round(t*t*(3-2*t)*10)/10;}
  // Strength multipliers for cleanup, deband and detail at a compression level (0-1); all 1 when unknown.
  function compressionScales(level){if(level===null||!Number.isFinite(level))return {cleanup:1,deband:1,detail:1};
    return {cleanup:.6+.8*level,deband:.6+.8*level,detail:1.2-.4*level};}
  // One-tap starting points. natural = Spec 3 defaults (docs/historico/spec3-implementacao.md); v9 = the previous defaults (docs/historico/analysis-v9.md); console = sharpness
  // 2 for less texture flicker (docs/historico/analysis-v9.1.md); the others trade fidelity for a purpose.
  const presets=Object.freeze({
    natural:{label:'Natural',description:'Padrão da Spec 3: nitidez 2, degradês 60%, sem Compressão nem Detalhe (menos GPU, índice visual maior).',values:{sharpness:2,cleanup:0,deband:.6,chroma:.75,detail:0,sharpening:'usm',lumaSharpen:true,neural:0,temporal:0,antialias:0,output:'auto'}},
    v9:{label:'Padrão v9',description:'Padrão anterior (v9): nitidez 3, Compressão 50%, Degradês 30%, Detalhe 20%. Mais GPU.',values:{sharpness:3,cleanup:.5,deband:.3,chroma:.75,detail:.2,sharpening:'usm',lumaSharpen:true,neural:0,temporal:0,antialias:0,output:'auto'}},
    console:{label:'Console',description:'Nitidez 2: menos cintilação de textura, aparência de console.',values:{sharpness:2,cleanup:.5,deband:.3,chroma:.75,detail:.1,sharpening:'usm',lumaSharpen:true,neural:0,temporal:0,antialias:0,output:'auto'}},
    sharp:{label:'Nítido',description:'Mais contorno e textura; mais cintilação em movimento.',values:{sharpness:4.5,cleanup:.35,deband:.2,chroma:.75,detail:.35,sharpening:'usm',lumaSharpen:true,neural:0,temporal:0,antialias:0,output:'auto'}},
    clean:{label:'Bitrate baixo',description:'Mais limpeza de blocos e degradês para streams muito comprimidos.',values:{sharpness:2.5,cleanup:.8,deband:.6,chroma:.75,detail:.1,sharpening:'usm',lumaSharpen:true,neural:0,temporal:0,antialias:0,output:'auto'}},
    light:{label:'Leve',description:'Menos passes na GPU: saída nativa, sem degradês nem detalhe.',values:{sharpness:3,cleanup:.35,deband:0,chroma:.5,detail:0,sharpening:'usm',lumaSharpen:true,neural:0,temporal:0,antialias:0,output:'native'}},
  });
  // Key of the preset whose values all match the settings, else 'custom'.
  function presetOf(settings){for(const [key,p] of Object.entries(presets))if(Object.entries(p.values).every(([k,v])=>settings[k]===v))return key;return 'custom';}
  // Indented JSON with each samplesMs array on one line (one number per line would multiply the size).
  function reportText(report){return JSON.stringify(report,(k,v)=>k==='samplesMs'&&Array.isArray(v)?'@@'+JSON.stringify(v)+'@@':v,2).replace(/"@@(\[[^"]*\])@@"/g,'$1');}
  // The Android app's WebView cannot download blobs: its bridge saves the file to Downloads instead.
  function downloadReport(report){const name='bx-v10.2.4-diagnostics-'+Date.now()+'.json';
    const text=reportText(report);
    if(typeof globalThis.BxAndroid?.saveFile==='function'){const where=globalThis.BxAndroid.saveFile(name,'application/json',text);if(where)return where;}
    const url=URL.createObjectURL(new Blob([text],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  const vertex='#version 300 es\nlayout(location=0) in vec2 position;void main(){gl_Position=vec4(position,0,1);}';
  // Spatial pass variants (Spec 3, docs/historico/spec2-estudo.md 10.2). The precision profile comes from the GPU:
  // mediump color math where mediump really is half precision (Adreno/Mali report 10 bits, Poco F7
  // spatial 2.9 -> 2.3 ms), highp elsewhere (Iris Xe and SwiftShader gain nothing and keep the
  // generic shader's exact output). Strengths stay uniforms: the compression adaptation moves them.
  function spatialPrecision(gl,requested='auto'){
    if(requested==='highp'||requested==='mediump')return requested;
    try{const f=gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER,gl.MEDIUM_FLOAT);return f&&f.precision>0&&f.precision<=10?'mediump':'highp';}catch{return 'highp';}
  }
  // What a variant compiles in: which filters run (strength > 0), the deband taps and the two flags.
  // These change only with the settings or an adaptation step, never per frame.
  function spatialProfile(u,precision='highp'){
    // Taps as the generic loop counts them: tap i runs while i < debandTaps.
    const deband=u.deband>0,taps=deband&&u.debandTaps>0?Math.min(4,Math.ceil(u.debandTaps)):0;
    return {precision,cleanup:u.cleanup>0,deband,taps,chroma:u.chroma>0,detail:u.detail>0,antialias:u.antialias>0,quantize:!!u.quantize,selective:!!u.selective};
  }
  // Cache key of a spatial profile: its fields joined with '.' (booleans as 1/0).
  function spatialKey(p){return [p.precision,p.cleanup,p.deband,p.taps,p.chroma,p.detail,p.antialias,p.quantize,p.selective].map(v=>v===true?1:v===false?0:v).join('.');}
  // Spatial shader source with the profile's #define lines inserted after its #version line.
  function spatialSource(code,p){
    const lines=['#define SPATIAL_FIXED 1','#define SPATIAL_PRECISION '+p.precision,'#define SPATIAL_TAPS '+p.taps.toFixed(1),'#define SPATIAL_QUANTIZE '+p.quantize,'#define SPATIAL_SELECTIVE '+p.selective];
    for(const k of ['cleanup','deband','chroma','detail','antialias'])lines.push('#define SPATIAL_'+k.toUpperCase()+' '+(p[k]?1:0));
    const at=code.indexOf('\n');return code.slice(0,at+1)+lines.join('\n')+'\n'+code.slice(at+1);
  }
  // SGSR precision as the spatial pass: mediump color math on half-precision GPUs, highp elsewhere.
  function sgsrSource(code,precision){const at=code.indexOf('\n');return code.slice(0,at+1)+'#define SGSR_PRECISION '+precision+'\n'+code.slice(at+1);}
  // What one frame runs, shared by the WebGL2 and WebGPU renderers (Spec 4): the filters left on by the
  // budget and their strengths, the scaler and the last pass with its uniforms. Each renderer only turns
  // this into draws. Neural restoration is WebGL2-only (gl: true); the WebGPU renderer hands such a frame back to
  // WebGL2 (rendererSupports). Temporal and the separate AA run on both since the 10.2.4 audit.
  // floatTargets: whether Qualidade gets 16-bit float targets (then the spatial pass does not dither).
  function framePlan(s,budget,w,h,outW,outH,floatTargets,diagnostic=false){
    const filtered=s.mode==='filtered',quality=s.processingMode==='quality',plan={filtered,quality,neural:0,spatial:null,temporal:0,antialias:0,scaler:null,final:null,gl:false};
    if(filtered){
      if(s.neural>0&&floatTargets&&budget.neuralAllowed)plan.neural=s.neural;
      const cleanup=budget.cleanupAllowed?s.cleanup:0,deband=s.deband*budget.debandScale;
      const chroma=budget.enhanceAllowed?s.chroma:0,detail=budget.enhanceAllowed?s.detail:0;
      const temporalEnabled=s.temporal>0&&budget.temporalAllowed;
      // Without temporal, AA runs inside the spatial pass (no extra full-frame pass).
      const antialias=s.antialias>0&&budget.antialiasAllowed?s.antialias:0,fusedAntialias=temporalEnabled?0:antialias;
      if(cleanup>0||deband>0||chroma>0||detail>0||fusedAntialias>0)
        plan.spatial={cleanup,deband,chroma,detail,antialias:fusedAntialias,debandTaps:budget.debandTaps,quantize:!(quality&&floatTargets),selective:s.spatialMode==='selective'};
      if(temporalEnabled){plan.temporal=s.temporal;plan.antialias=antialias;}
      // Where the AA runs (audit C03): 'separate' after temporal, 'fused' in the spatial pass, null when off.
      plan.antialiasPath=antialias>0?(temporalEnabled?'separate':'fused'):null;
      // Upscale: EASU then the sharpening pass, or SGSR alone as the last pass (item 5). At native
      // output SGSR is never used: the sharpening pass stays (SGSR was measured only when scaling).
      if(s.upscale&&outW>w&&outH>h)plan.scaler=s.scaler==='sgsr'?'sgsr':'easu';
    }
    // One last pass to the output: SGSR (scaling and sharpening, with the finishing of the sharpening
    // pass), or one sharpening stage. 'native' follows the Better xCloud menu (CAS/USM). The
    // reference applies the same method and strength with the unmodified upstream shader.
    if(plan.scaler==='sgsr')plan.final={name:'sgsr',key:'source',uniforms:{...sgsrParams(s.sharpness),brightness:1,contrast:s.contrast,saturation:s.saturation,shadows:s.shadows,deband:s.deband*budget.debandScale,diagnostic}};
    else{const method=s.sharpening==='native'?s.processing:s.sharpening;
      const name=s.mode!=='original'&&method==='rcas'?'rcas':filtered?'casFiltered':'cas';
      plan.final={name,key:'data',filterId:method==='usm'?1:2,uniforms:{iResolution:[outW,outH],qualityMode:filtered&&quality,rcasStrength:s.sharpness/10,haloMargin:(2+s.sharpness)/255,noiseFloor:s.noiseFloor/255,lumaSharpen:s.lumaSharpen,sharpenFactor:s.mode==='original'?0:s.mode==='cas'?s.sharpness/1.2:s.sharpness/(quality?1:1.2),brightness:1,contrast:filtered?s.contrast:1,saturation:filtered?s.saturation:1,shadows:filtered?s.shadows:0,deband:filtered?s.deband*budget.debandScale:0,diagnostic}};}
    plan.gl=plan.neural>0;
    return plan;
  }
  // Whether the WebGPU renderer draws this plan; otherwise the frame goes to WebGL2 (same image).
  function rendererSupports(plan){return !plan.gl;}
  // What a frame really runs, from the plan that draws it (audit C02/C08): the strengths after the compression
  // adaptation and the GPU budget, next to what the settings ask (requested) and what the budget cut (cuts).
  function planEffective(plan,s,budget){const sp=plan.spatial;
    return {mode:s.mode,neural:plan.neural,temporal:plan.temporal,antialias:plan.antialiasPath==='separate'?plan.antialias:sp?.antialias||0,antialiasPath:plan.antialiasPath??null,
      cleanup:sp?.cleanup||0,deband:sp?.deband||0,debandTaps:sp&&sp.deband>0?sp.debandTaps:0,chroma:sp?.chroma||0,detail:sp?.detail||0,scaler:plan.scaler,final:plan.final?.name??null,
      requested:{neural:s.neural,temporal:s.temporal,antialias:s.antialias,cleanup:s.cleanup,deband:s.deband,chroma:s.chroma,detail:s.detail,output:s.output},
      cuts:budget.cutState(s),revision:budget.revision};}
  // Renderer for the 'auto' setting (Spec 4). WebGPU only on a GPU where both acceptance criteria of
  // docs/spec4-webgpu.md were met: an image equivalent to WebGL2 and a GPU cost equal or lower than WebGL2
  // in a 30 FPS session. Entries are adapter {vendor, architecture} pairs; none qualified so far.
  const AUTO_WEBGPU=Object.freeze([]);
  // 'webgpu' only for an adapter listed in AUTO_WEBGPU, else 'webgl2'.
  function autoRenderer(adapter){return adapter&&AUTO_WEBGPU.some(a=>a.vendor===adapter.vendor&&a.architecture===adapter.architecture)?'webgpu':'webgl2';}
  // Configuration of one frame in the measurement (diagnostics segment), shared by both renderers.
  function segmentConfig(s,budget,w,h,outW,outH,revision,diagnostic,floatTargets,renderer){
    const filtered=s.mode==='filtered',{hud:_hud,hudPosition:_position,...measured}=s;
    const config={settings:measured,diagnostic,source:[w,h],output:[outW,outH],revision,effective:{neural:filtered&&floatTargets&&budget.neuralAllowed?s.neural:0,temporal:filtered&&s.temporal>0&&budget.temporalAllowed,antialiasPath:filtered&&s.antialias>0&&budget.antialiasAllowed?(s.temporal>0&&budget.temporalAllowed?'separate':'fused'):null,cleanup:filtered&&budget.cleanupAllowed?s.cleanup:0,chroma:filtered&&budget.enhanceAllowed?s.chroma:0,detail:filtered&&budget.enhanceAllowed?s.detail:0,deband:filtered?s.deband*budget.debandScale:0,debandTaps:filtered&&s.deband>0?budget.debandTaps:0,antialias:filtered&&budget.antialiasAllowed?s.antialias:0,scaler:filtered&&s.upscale&&outW>w&&outH>h?s.scaler:null}};
    if(renderer)config.renderer=renderer;return config;
  }
  class Engine {
    // options.spatialPrecision: 'auto' (from the GPU), 'highp' or 'mediump'; options.spatialVariants:
    // false keeps the generic uniform-driven spatial shader (benches, comparisons); options.diagnostics:
    // a measurement shared with another renderer of the same player (the recording survives a switch);
    // options.settings: the current settings, whose spatial variant is pre-warmed with the default one.
    constructor(gl,shaders,options={}){
      this.gl=gl;this.renderer='webgl2';this.programs={};this.targets={};this.queries=[];this.budget=this.newBudget();this.previous=null;this.frames=0;this.diagnostics=options.diagnostics||createDiagnostics();this.ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');
      this.fenceTiming=!this.ext&&typeof gl.fenceSync==='function';this.fence=null;this.fenceAt=-Infinity;this.fenceValues=[];this.fenceGeneration=0;this.gpuEstimate=null;
      // flights: one fence per rendered frame until the GPU finishes it (busy(), audit 10.2.4 E1).
      this.flights=[];this.canFence=typeof gl.fenceSync==='function';
      this.floatTargets=!!gl.getExtension('EXT_color_buffer_float');
      this.spatialPrecision=spatialPrecision(gl,options.spatialPrecision);this.spatialCode=options.spatialVariants===false?null:shaders.spatial||null;
      this.spatialJobs=new Map();this.spatialUsed=new Map();this.spatialFailed=new Set();this.parallelCompile=gl.getExtension('KHR_parallel_shader_compile');
      // trace: the pass names of the frame being rendered, only while a measurement is active (null otherwise).
      this.trace=null;const t0=clock();
      try {
        this.vao=gl.createVertexArray();gl.bindVertexArray(this.vao);this.buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,this.buffer);
        gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
        for(const [name,code]of Object.entries(shaders))this.programs[name]=this.compile(name==='sgsr'?sgsrSource(code,this.spatialPrecision):code);
        this.diagnostics.event('compile',{name:'programs',count:Object.keys(this.programs).length,ms:clock()-t0});
        // Pre-warmed with the rest: the spatial variant of the default settings on an RGBA8 target and, when the
        // settings are given, the one they use (audit F8: without KHR_parallel_shader_compile it would otherwise
        // be finished, blocking, inside the second frame).
        if(this.spatialCode){const d=defaults;this.spatialVariant({cleanup:d.cleanup,deband:d.deband,chroma:d.chroma,detail:d.detail,antialias:d.antialias,debandTaps:4,quantize:true,selective:d.spatialMode==='selective'},true);
          if(options.settings){const plan=framePlan(normalize(options.settings),this.budget,1920,1080,1920,1080,this.floatTargets);if(plan.spatial)this.spatialVariant(plan.spatial,true);}}
        // Two upload textures (audit 10.2.4 E4): with temporal they alternate, so the previous raw frame is the other one.
        this.inputs=[gl.createTexture(),gl.createTexture()];for(const t of this.inputs)this.configure(t);this.inputIndex=0;this.input=this.inputs[0];
      }catch(e){this.destroy();throw e;}finally{gl.bindVertexArray(null);}
      // Time spent compiling in the constructor (programs and pre-warmed variants): reported in the measurement metadata.
      this.warmMs=clock()-t0;
    }
    // New GPU budget whose reductions are logged as 'degrade' events in the measurement.
    newBudget(){const b=createBudget();b.ondegrade=(reason,revision,step)=>this.diagnostics.event('degrade',{reason,revision,step});return b;}
    // Compilation in two halves: start() issues the work without waiting, finish() reads the status
    // (which waits for the compiler) and deletes the shader objects.
    startProgram(fragment){const gl=this.gl,program=gl.createProgram(),objects=[];
      for(const [kind,code]of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){const s=gl.createShader(kind);objects.push(s);gl.shaderSource(s,code);gl.compileShader(s);gl.attachShader(program,s);}
      gl.linkProgram(program);return {program,objects};}
    // Second half: checks the link (throws the shader or program log and deletes it) and frees the shaders.
    finishProgram({program,objects}){const gl=this.gl;try{
      if(!gl.getProgramParameter(program,gl.LINK_STATUS)){
        for(const s of objects)if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));
        throw new Error(gl.getProgramInfoLog(program));}
      return {program,locations:{}};
    }catch(e){gl.deleteProgram(program);throw e;}finally{for(const s of objects)gl.deleteShader(s);}}
    // Compiles and links a fragment shader with the shared vertex shader, blocking.
    compile(fragment){return this.finishProgram(this.startProgram(fragment));}
    // Program name for the spatial pass with these uniforms. A new profile is compiled once and kept
    // (up to 8, least recently used out); until it is ready the generic shader draws, so a settings or
    // adaptation change never waits for the compiler inside a frame. Its status is read from the next
    // frame on (the browser's GPU process compiles in the meantime), or when KHR_parallel_shader_compile
    // reports it done. A variant that fails to build leaves the generic shader for that profile.
    spatialVariant(u,wait=false){
      if(!this.spatialCode)return 'spatial';
      const gl=this.gl,name='spatial@'+spatialKey(spatialProfile(u,this.spatialPrecision));
      if(!this.programs[name]){
        if(this.spatialFailed.has(name))return 'spatial';
        let job=this.spatialJobs.get(name);
        if(!job){job=this.startProgram(spatialSource(this.spatialCode,spatialProfile(u,this.spatialPrecision)));job.frame=this.frames;this.spatialJobs.set(name,job);}
        // Without KHR_parallel_shader_compile the status read blocks until the link ends: give the GPU process 8 frames
        // first (audit 10.2.4); with it, read as soon as it reports completion.
        if(!wait&&(this.frames-job.frame<(this.parallelCompile?1:8)||this.parallelCompile&&!gl.getProgramParameter(job.program,this.parallelCompile.COMPLETION_STATUS_KHR)))return 'spatial';
        this.spatialJobs.delete(name);const t0=clock();
        try{this.programs[name]=this.finishProgram(job);}catch(e){this.spatialFailed.add(name);this.diagnostics.event('compile-failed',{name,ms:clock()-t0});console.warn('[BxRestoration] spatial variant failed, using the generic shader',name,e);return 'spatial';}
        // ms: the blocking finish (link status read); frames: how many frames the generic shader drew meanwhile.
        this.diagnostics.event('compile',{name,ms:clock()-t0,wait,frames:this.frames-job.frame});
      }
      this.spatialUsed.delete(name);this.spatialUsed.set(name,this.frames);
      if(this.spatialUsed.size>8){const [old]=this.spatialUsed.keys();this.spatialUsed.delete(old);gl.deleteProgram(this.programs[old].program);delete this.programs[old];}
      return name;
    }
    // Binds texture and sets linear filtering with clamp-to-edge wrapping.
    configure(texture){const gl=this.gl;gl.bindTexture(gl.TEXTURE_2D,texture);
      for(const p of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,p,gl.LINEAR);
      for(const p of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,p,gl.CLAMP_TO_EDGE);}
    // Render target name at w x h (RGBA16F when precise and float targets exist, else RGBA8), reallocated on change.
    target(name,w,h,precise=false){const gl=this.gl,fp=precise&&this.floatTargets;this.usedTargets?.add(name);let t=this.targets[name];if(t&&t.w===w&&t.h===h&&t.fp===fp)return t;
      if(t){gl.deleteTexture(t.texture);gl.deleteFramebuffer(t.fbo);}
      this.diagnostics.event('target',{name,w,h,bytes:w*h*(fp?8:4),realloc:!!t});
      t={w,h,fp,texture:gl.createTexture(),fbo:gl.createFramebuffer()};this.targets[name]=t;this.configure(t.texture);
      gl.texImage2D(gl.TEXTURE_2D,0,fp?gl.RGBA16F:gl.RGBA8,w,h,0,gl.RGBA,fp?gl.HALF_FLOAT:gl.UNSIGNED_BYTE,null);
      gl.bindFramebuffer(gl.FRAMEBUFFER,t.fbo);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,t.texture,0);
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw incompleteFbo();return t;
    }
    // Two RGBA16F color attachments written by one pass (neural features).
    targetPair(name,w,h){const gl=this.gl;this.usedTargets?.add(name);let t=this.targets[name];if(t&&t.w===w&&t.h===h)return t;
      if(t){gl.deleteTexture(t.texture);gl.deleteTexture(t.second);gl.deleteFramebuffer(t.fbo);}
      this.diagnostics.event('target',{name,w,h,bytes:w*h*16,realloc:!!t});
      t={w,h,fp:true,texture:gl.createTexture(),second:gl.createTexture(),fbo:gl.createFramebuffer()};this.targets[name]=t;
      gl.bindFramebuffer(gl.FRAMEBUFFER,t.fbo);
      for(const [i,texture] of [t.texture,t.second].entries()){this.configure(texture);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA16F,w,h,0,gl.RGBA,gl.HALF_FLOAT,null);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0+i,gl.TEXTURE_2D,texture,0);}
      gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1]);
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw incompleteFbo();return t;
    }
    // Draws a full-screen triangle with program name into target (null = canvas), binding textures and uniforms.
    draw(name,target,w,h,textures={},uniforms={}){
      const gl=this.gl,p=this.programs[name];if(this.trace)this.trace.push(name);gl.bindVertexArray(this.vao);gl.bindFramebuffer(gl.FRAMEBUFFER,target?target.fbo:null);gl.viewport(0,0,w,h);gl.useProgram(p.program);
      // Cache misses too (null): shared uniform sets name uniforms some programs lack.
      const location=k=>Object.hasOwn(p.locations,k)?p.locations[k]:(p.locations[k]=gl.getUniformLocation(p.program,k));
      let slot=0;for(const [key,texture]of Object.entries(textures)){gl.activeTexture(gl.TEXTURE0+slot);gl.bindTexture(gl.TEXTURE_2D,texture);gl.uniform1i(location(key),slot++);}
      for(const [key,value]of Object.entries({outputSize:[w,h],...uniforms})){
        if(typeof value==='boolean')gl.uniform1i(location(key),value?1:0);
        else if(Array.isArray(value))gl.uniform2f(location(key),...value);
        else gl.uniform1f(location(key),value);
      }
      gl.drawArrays(gl.TRIANGLES,0,3);
    }
    // Deletes the GPU timer queries of a pending sample (one, or two for a deferred frame).
    dropQuery(item){for(const q of [].concat(item.q))this.gl.deleteQuery(q);}
    // A slot leaving the pacer without being presented: its render() time still counts, its frame was discarded.
    flushSlot(t){if(t.pendingQuery){this.queries.push(t.pendingQuery);t.pendingQuery=null;}t.final=null;this.diagnostics.discarded(t.ticket);t.ticket=null;}
    // Drops the fences of frames the GPU finished (status read without blocking) or sent over FLIGHT_TIMEOUT_MS ago;
    // a lost context drops them all.
    pruneFlights(){const gl=this.gl;if(gl.isContextLost()){this.flights=[];return;}const now=performance.now();
      this.flights=this.flights.filter(f=>{if(now-f.at<FLIGHT_TIMEOUT_MS&&gl.getSyncParameter(f.sync,gl.SYNC_STATUS)!==gl.SIGNALED)return true;gl.deleteSync(f.sync);return false;});}
    // Frames rendered and not yet finished by the GPU.
    get inFlight(){return this.flights.length;}
    // True with MAX_IN_FLIGHT frames still on the GPU: the caller skips the next frame instead of queuing it.
    busy(){this.pruneFlights();return this.flights.length>=MAX_IN_FLIGHT;}
    // Reads finished GPU timer queries into the budget and the measurement; a disjoint drops them all.
    poll(){const gl=this.gl;if(!this.ext)return;
      if(gl.getParameter(this.ext.GPU_DISJOINT_EXT)){for(const item of this.queries)this.dropQuery(item);this.queries=[];this.diagnostics.disjoint();return;}
      // A deferred frame (render + present) is one sample made of two queries.
      while(this.queries.length&&[].concat(this.queries[0].q).every(q=>gl.getQueryParameter(q,gl.QUERY_RESULT_AVAILABLE))){
        const item=this.queries.shift();if(item.revision===this.budget.revision){const ms=[].concat(item.q).reduce((a,q)=>a+gl.getQueryParameter(q,gl.QUERY_RESULT),0)/1e6;this.budget.sample(ms,item.mode);this.diagnostics.sample(item.segment,ms,'timer');}this.dropQuery(item);}
    }
    // Without the timer query (Android WebView), every 0.5 s a fence after a frame, polled on later tasks,
    // times it from its first command until the GPU finished it: an upper bound of the GPU time (it also
    // counts work queued before it), shown as an estimate and never used to reduce the treatment.
    startFence(start,mode,segment,scope){const gl=this.gl,sync=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);if(!sync)return;gl.flush();
      this.fenceAt=start;this.fence={sync,start,mode,segment,scope,generation:this.fenceGeneration,checked:null};setTimeout(()=>this.pollFence(),1);}
    // Checks the pending fence every 1 ms up to 250 ms, then records it in the GPU estimate (p50/p95).
    pollFence(){const gl=this.gl,f=this.fence;if(!f)return;
      if(gl.isContextLost()){this.fence=null;return;}
      const now=performance.now(),signaled=gl.getSyncParameter(f.sync,gl.SYNC_STATUS)===gl.SIGNALED,gap=f.checked===null?0:now-f.checked;
      if(!signaled&&now-f.start<250){f.checked=now;setTimeout(()=>this.pollFence(),1);return;}
      // A late reading measures the delay, not the GPU: a hidden page throttles timers, and a long task
      // between two polls hides when the fence finished. The first poll waits for the rendering update.
      gl.deleteSync(f.sync);this.fence=null;if(!signaled||now-f.start>=250||gap>20)return;
      const ms=now-f.start;this.diagnostics.sample(f.segment,ms,'fence',f.scope);
      if(f.mode!=='filtered'||f.generation!==this.fenceGeneration)return;
      if(this.gpuEstimate?.fenceScope!==f.scope)this.fenceValues=[];
      this.fenceValues.push(ms);if(this.fenceValues.length>30)this.fenceValues.shift();
      const sorted=[...this.fenceValues].sort((a,b)=>a-b);this.gpuEstimate={fenceScope:f.scope,p50:sorted[(sorted.length-1)>>1],p95:sorted[Math.ceil(sorted.length*.95)-1],count:sorted.length};
    }
    // Output size for these settings after the budget (reset on a new GPU limit); polls timer queries first.
    outputSize(w,h,settings){
      if(this.budget.limitMs!==settings.gpuBudget){this.resetBudget();this.budget.limitMs=settings.gpuBudget;}
      this.budget.configure(settings,h);this.poll();
      return outputSize(w,h,this.budget.outputFor(settings));
    }
    // outputTarget: draw the final pass into that persistent texture instead of the canvas, so a
    // frame pacer can present it later with present(). Names starting with 'paced' stay allocated.
    // deferFinal (Spec 3 item 8, with outputTarget): the texture keeps the input of the last pass
    // (sharpening or SGSR) and present() draws that pass straight to the canvas, instead of drawing
    // it here and copying the result there: one full-screen copy less per frame. The last
    // intermediate target is handed to the slot without a copy; the video upload and the temporal
    // history, which the next frame reuses, are copied at source size.
    render(video,outW,outH,rawSettings,time,diagnostic=false,outputTarget=null,deferFinal=false){
      const gl=this.gl,s=normalize(rawSettings),w=video.videoWidth||video.displayWidth||video.width,h=video.videoHeight||video.displayHeight||video.height;
      if(!w||!h||gl.isContextLost())return false;
      const started=performance.now();let deferredSlot=null;
      if(this.budget.limitMs!==s.gpuBudget){this.resetBudget();this.budget.limitMs=s.gpuBudget;}
      this.budget.configure(s,h);
      this.poll();let q=null;
      const revision=this.budget.revision;
      const segment=this.diagnostics.active?this.diagnostics.frame(segmentConfig(s,this.budget,w,h,outW,outH,revision,diagnostic,this.floatTargets,'webgl2'),performance.now()):null;
      this.usedTargets=new Set();this.trace=segment?['upload']:null;
      if(this.ext&&this.queries.length<4){q=gl.createQuery();gl.beginQuery(this.ext.TIME_ELAPSED_EXT,q);}
      try{
        const plan=framePlan(s,this.budget,w,h,outW,outH,this.floatTargets,diagnostic);this.effective=planEffective(plan,s,this.budget);
        if(plan.temporal>0)this.inputIndex^=1;this.input=this.inputs[this.inputIndex];
        gl.activeTexture(gl.TEXTURE0);this.configure(this.input);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,video);
        let source=this.input;
        if(plan.filtered){
          // Neural restoration first: trained on decoded stream luma (tools/nn), needs float targets.
          if(plan.neural>0){
            const features=this.targetPair('nnFeatures',w,h),restored=this.target('neural',w,h,plan.quality);
            this.draw('nnFeatures',features,w,h,{source});
            this.draw('nnApply',restored,w,h,{source,featA:features.texture,featB:features.second},{strength:plan.neural});source=restored.texture;
          }
          if(plan.spatial){
            const spatial=this.target('spatial',w,h,plan.quality),u=plan.spatial;
            this.draw(this.spatialVariant(u),spatial,w,h,{source},u);source=spatial.texture;
          }
          const temporalEnabled=plan.temporal>0;
          if(temporalEnabled){
            const qw=Math.max(1,Math.ceil(w/4)),qh=Math.max(1,Math.ceil(h/4));
            const index=(this.historyIndex||0)^1;
            const low=this.target('low'+index,qw,qh),prevLow=this.target('low'+(index^1),qw,qh),history=this.target('history'+(index^1),w,h,true);
            // Audit C07: the quarter-size luma of the motion search averages the whole 4x4 area (4 bilinear taps),
            // so fine periodic detail does not alias into a false pattern before the coarse search.
            this.draw('downsample',low,qw,qh,{source:this.input});
            // Audit C06: the fine search compares the raw frame with the previous raw frame (same signal as the
            // coarse search), not with the processed history; the history is only blended. The previous raw frame is
            // the other upload texture (audit 10.2.4 E4: no copy).
            const prevRaw=this.inputs[this.inputIndex^1];
            const valid=historyValid(this.previous,time,w,h);
            const cut=this.target('cut',1,1);this.draw('cut',cut,1,1,{source:low.texture,previous:prevLow.texture});
            const motion=this.target('motion',Math.max(1,Math.ceil(w/16)),Math.max(1,Math.ceil(h/16)));
            gl.bindTexture(gl.TEXTURE_2D,motion.texture);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
            this.draw('motion',motion,motion.w,motion.h,{source:low.texture,previous:prevLow.texture,cut:cut.texture,fullSource:this.input,fullPrevious:prevRaw},{validHistory:valid});
            const temporal=this.target('history'+index,w,h,true);
            this.draw('temporal',temporal,w,h,{source,history:history.texture,motion:motion.texture},{temporal:valid?plan.temporal:0});source=temporal.texture;
            this.historyIndex=index; // Ping-pong retains both histories without two extra copies.
          }
          this.previous=temporalEnabled?{time,w,h}:null;
          if(plan.antialias>0){const aa=this.target('aa',w,h,plan.quality);this.draw('antialias',aa,w,h,{source},{amount:plan.antialias});source=aa.texture;}
          if(plan.scaler==='easu'){const scaled=this.target('scaled',outW,outH,plan.quality);this.draw('easu',scaled,outW,outH,{source});source=scaled.texture;}
        }else this.previous=null;
        const final={...plan.final,textures:{[plan.final.key]:source}};
        if(outputTarget&&deferFinal){
          const old=this.targets[outputTarget];if(old)this.flushSlot(old);
          const owner=source===this.input?null:Object.keys(this.targets).find(k=>this.targets[k].texture===source&&!k.startsWith('history')&&!k.startsWith('raw')&&!k.startsWith('paced'));
          let slot;
          if(owner){slot=this.targets[owner];this.targets[outputTarget]=slot;if(old)this.targets[owner]=old;else delete this.targets[owner];}
          else{const fp=source!==this.input;slot=this.target(outputTarget,w,h,fp);this.draw('copy',slot,w,h,{source});}
          slot.final={name:final.name,filterId:final.filterId,key:Object.keys(final.textures)[0],uniforms:final.uniforms,w:outW,h:outH};deferredSlot=slot;
          // The last pass is scheduled for present(): marked so in the sequence; present() counts it when it runs.
          if(this.trace)this.trace.push(final.name+(final.filterId?'#'+final.filterId:'')+'@present');
        }else this.drawFinal(final,outputTarget?this.target(outputTarget,outW,outH):null,outW,outH);
        if(segment)this.diagnostics.passes(segment,this.trace.join(','),final);
        // Audit C09: the frame's ticket. Straight to the canvas it is presented now; in a slot, at present().
        const ticket=segment?this.diagnostics.rendered(segment,!!deferredSlot,!outputTarget):null;
        if(outputTarget){const t=this.targets[outputTarget];if(t)t.ticket=ticket;}else this.lastPresented=ticket;
        if(this.fenceTiming&&!this.fence&&started-this.fenceAt>=500)this.startFence(started,s.mode,segment,deferredSlot?'before-final':'full-frame');
        // Flushed at once: an offscreen frame (Fluidez slot) may otherwise wait for the next canvas draw to reach the GPU.
        if(this.canFence){this.pruneFlights();const sync=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);if(sync){this.flights.push({sync,at:performance.now()});gl.flush();}}
        this.frames++;return true;
      }finally{this.trace=null;
        if(q){gl.endQuery(this.ext.TIME_ELAPSED_EXT);const item={q,mode:s.mode,revision,segment};if(deferredSlot)deferredSlot.pendingQuery=item;else this.queries.push(item);}
        for(const [name,t] of Object.entries(this.targets))if(!this.usedTargets.has(name)&&!name.startsWith('paced')){
          gl.deleteTexture(t.texture);if(t.second)gl.deleteTexture(t.second);gl.deleteFramebuffer(t.fbo);delete this.targets[name];
        }
        this.usedTargets=null;
        gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.bindVertexArray(null);gl.activeTexture(gl.TEXTURE0);
      }
    }
    // Runs the frame's last pass (setting its filterId uniform, location cached per program) into target or the canvas.
    drawFinal(f,target,w,h){if(f.filterId){const gl=this.gl,p=this.programs[f.name];gl.useProgram(p.program);
      if(!Object.hasOwn(p.locations,'filterId'))p.locations.filterId=gl.getUniformLocation(p.program,'filterId');gl.uniform1i(p.locations.filterId,f.filterId);}
      this.draw(f.name,target,w,h,f.textures,f.uniforms);if(this.trace&&f.filterId)this.trace[this.trace.length-1]+='#'+f.filterId;}
    // Shows a frame stored by render(...,outputTarget) on the canvas (exact copy at output size).
    // A deferred slot (render(...,deferFinal)) runs its last pass here, timed with its render().
    present(name){const t=this.targets[name],gl=this.gl;if(!t||gl.isContextLost())return false;
      if(t.final){const item=t.pendingQuery;t.pendingQuery=null;let q=null;if(item&&this.ext){q=gl.createQuery();gl.beginQuery(this.ext.TIME_ELAPSED_EXT,q);}
        this.drawFinal({...t.final,textures:{[t.final.key]:t.texture}},null,t.final.w,t.final.h);
        if(q){gl.endQuery(this.ext.TIME_ELAPSED_EXT);item.q=[].concat(item.q,q);}if(item)this.queries.push(item);}
      else this.draw('copy',null,t.w,t.h,{source:t.texture});gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.bindVertexArray(null);gl.activeTexture(gl.TEXTURE0);
      // Audit C09: the frame on screen now (its segment receives the display/wait intervals).
      this.diagnostics.presented(t.ticket);this.lastPresented=t.ticket;return true;}
    // Frees the 'paced' slots, discarding their frames; keepTargets only closes their pending query and ticket.
    releasePaced(keepTargets=false){const gl=this.gl;for(const [name,t] of Object.entries(this.targets))if(name.startsWith('paced')){
      if(keepTargets){this.flushSlot(t);continue;}
      if(t.pendingQuery)this.dropQuery(t.pendingQuery);this.diagnostics.discarded(t.ticket);gl.deleteTexture(t.texture);gl.deleteFramebuffer(t.fbo);delete this.targets[name];}}
    // Drops the temporal history so the next frame starts without it.
    resetHistory(){this.previous=null;}
    // Fresh budget: drops pending timer queries, the temporal history and the fence estimate.
    resetBudget(){for(const item of this.queries)this.dropQuery(item);this.queries=[];for(const t of Object.values(this.targets))if(t.pendingQuery){this.dropQuery(t.pendingQuery);t.pendingQuery=null;}this.budget=this.newBudget();this.resetHistory();this.fenceGeneration++;this.fenceValues=[];this.gpuEstimate=null;}
    // Deletes every GL object the engine owns (targets, programs, queries, fence, pending compiles).
    destroy(){const gl=this.gl;
      for(const t of Object.values(this.targets)){gl.deleteTexture(t.texture);if(t.second)gl.deleteTexture(t.second);gl.deleteFramebuffer(t.fbo);}
      for(const p of Object.values(this.programs))gl.deleteProgram(p.program);
      for(const item of this.queries)this.dropQuery(item);for(const t of Object.values(this.targets))if(t.pendingQuery)this.dropQuery(t.pendingQuery);
      if(this.fence){gl.deleteSync(this.fence.sync);this.fence=null;}for(const f of this.flights||[])gl.deleteSync(f.sync);this.flights=[];
      for(const job of this.spatialJobs?.values()||[]){gl.deleteProgram(job.program);for(const s of job.objects)gl.deleteShader(s);}this.spatialJobs?.clear();this.spatialUsed?.clear();
      for(const t of this.inputs||[])gl.deleteTexture(t);gl.deleteBuffer(this.buffer);gl.deleteVertexArray(this.vao);this.targets={};this.programs={};this.queries=[];
    }
  }
  globalThis.BxRestoration={MAX_IN_FLIGHT,FLIGHT_TIMEOUT_MS,readStats,createAutoFluidity,autoRenderer,AUTO_WEBGPU,framePlan,planEffective,rendererSupports,segmentConfig,sgsrParams,sgsrSource,spatialPrecision,spatialProfile,spatialKey,spatialSource,liveCadence,cadenceMargin,streamSummary,qpFromBitsPerPixel,compressionLevel,compressionScales,presets,presetOf,createPacer,createRtpClock,frameStats,serverCadenceStats,applySmoothing,h264Profile,decoderSummary,createDiagnostics,captureVideoStats,downloadReport,Engine,defaults,normalize,historyValid,createBudget,outputSize,resolveOutput};
})();

/* WebGPU renderer (Spec 4, docs/spec4-webgpu.md): the frames of Engine (WebGL2) drawn with the WGSL ports in
   src/webgpu, embedded by tools/build.py as BxWgsl. Shared with WebGL2: BxRestoration.framePlan (what each
   frame runs and with which uniforms), the spatial profiles, the budget and the diagnostics. Only resources,
   frame import and draws live here. Neural restoration stays in WebGL2 (rendererSupports); temporal and the separate
   AA run here too since the 10.2.4 audit. */
(() => {
  const R=globalThis.BxRestoration;
  const t=globalThis.BxI18n?.t||((s,...a)=>s.replace(/\{(\d)\}/g,(m,i)=>a[i]??m));
  // Field order of each WGSL uniform struct (all f32; padded to 16 bytes).
  const PACK={
    // Strengths: cleanup, deband, chroma, detail, antialias, then taps, quantize and selective.
    spatial:u=>[u.cleanup,u.deband,u.chroma,u.detail,u.antialias,u.debandTaps,u.quantize?1:0,u.selective?1:0],
    // Params: output size.
    easu:(u,w,h)=>[w,h,0,0],
    // Params: resolution, strengths, color finish, halo limiter and flags (filterId, quality, luma, diagnostic).
    cas:u=>[u.iResolution[0],u.iResolution[1],u.sharpenFactor,u.brightness,u.contrast,u.saturation,u.shadows,u.deband,u.haloMargin,u.noiseFloor,u.filterId,u.qualityMode?1:0,u.lumaSharpen?1:0,u.diagnostic?1:0,0,0],
    // Params: output size, RCAS strength, halo limiter, color finish and flags.
    rcas:(u,w,h)=>[w,h,u.rcasStrength,u.haloMargin,u.noiseFloor,u.contrast,u.saturation,u.shadows,u.deband,u.diagnostic?1:0,u.lumaSharpen?1:0,0],
    // Params: output size, sharpness, edge threshold, color finish and diagnostic flag.
    sgsr:(u,w,h)=>[w,h,u.sharp,u.threshold,u.brightness,u.contrast,u.saturation,u.shadows,u.deband,u.diagnostic?1:0,0,0],
    // No parameters: one zeroed vec4.
    copy:()=>[0,0,0,0],
    // Temporal passes (audit 10.2.4): output size; none; output size and validHistory; strength; AA amount.
    downsample:(u,w,h)=>[w,h,0,0],cut:()=>[0,0,0,0],motion:(u,w,h)=>[w,h,u.validHistory?1:0,0],temporal:u=>[u.temporal,0,0,0],antialias:u=>[u.amount,0,0,0],
  };
  // Shader file and pipeline constants of each pass name used by framePlan.
  const SHADER={spatial:'spatial',easu:'easu',cas:'cas',casFiltered:'cas',rcas:'rcas',sgsr:'sgsr',copy:'copy',downsample:'downsample',cut:'cut',motion:'motion',temporal:'temporal',antialias:'antialias'};
  const CONSTANTS={cas:{LIMIT:0},casFiltered:{LIMIT:1}};
  // Spatial variant: the same profile as the WebGL2 variants, as pipeline-overridable constants.
  function spatialConstants(p){const b=v=>v?1:0;return {FIXED:1,CLEANUP:b(p.cleanup),DEBAND:b(p.deband),CHROMA:b(p.chroma),DETAIL:b(p.detail),ANTIALIAS:b(p.antialias),TAPS:p.taps,QUANTIZE:b(p.quantize),SELECTIVE:b(p.selective)};}
  // WGSL files of each module after common.wgsl: the spatial filters are one function (spatial.wgsl) with a
  // fragment entry (texture source) and a compute entry (workgroup tile of the imported frame).
  // cut, motion and temporal read more than one texture: multi.wgsl declares bindings 3-6 of the 'multi' layout.
  const PARTS={spatial:['spatial','spatial-fs'],spatialCompute:['spatial','spatial-cs'],cut:['multi','cut'],motion:['multi','motion'],temporal:['multi','temporal']};
  // Pipelines of the temporal path, [pass, layout kind, target format], built on first use (temporalReady).
  const TEMPORAL=[['downsample','tex','rgba8unorm'],['cut','multi','rgba8unorm'],['motion','multi','rgba8unorm'],['temporal','multi','rgba16float'],
    ['antialias','tex','rgba8unorm'],['antialias','tex','rgba16float'],['copy','tex','rgba16float']];
  // WGSL source of a module: common.wgsl plus its parts, with source type and LOAD/SAMPLE for kind ext or tex.
  function wgsl(name,kind,format){let code=[globalThis.BxWgsl.common,...(PARTS[name]||[name]).map(p=>globalThis.BxWgsl[p])].join('\n');const ext=kind==='ext';
    if(format)code=code.replaceAll('OUT_FORMAT',format);
    return code.replaceAll('SRC_TYPE',ext?'texture_external':'texture_2d<f32>').replaceAll('LOAD(','loadSource(').replaceAll('SAMPLE(','sampleSource(')+
      (ext?'\nfn loadSource(c:vec2i)->vec4f{return textureLoad(source,c);}\nfn sampleSource(uv:vec2f)->vec4f{return textureSampleBaseClampToEdge(source,linearSampler,uv);}\n'
        :'\nfn loadSource(c:vec2i)->vec4f{return textureLoad(source,c,0);}\nfn sampleSource(uv:vec2f)->vec4f{return textureSampleLevel(source,linearSampler,uv,0.0);}\n');}
  // Whether source is a decoded frame (VideoFrame or <video>), imported as an external texture.
  const isFrame=s=>typeof VideoFrame!=='undefined'&&s instanceof VideoFrame||typeof HTMLVideoElement!=='undefined'&&s instanceof HTMLVideoElement;
  const SLOTS=16,PENDING=4;
  class GpuEngine {
    // Use create(): the device and the pipelines of the default frame are ready before the first frame.
    constructor(device,context,format,options){
      this.device=device;this.context=context;this.format=format;this.options=options;this.diagnostics=options.diagnostics||R.createDiagnostics();this.budget=this.newBudget();
      this.frames=0;this.previous=null;this.floatTargets=true;this.fenceTiming=false;this.gpuEstimate=null;this.targets={};this.pipelines=new Map();this.jobs=new Map();this.failedVariants=new Set();
      this.modules={};this.uniforms=new Map();this.failed=null;this.onfail=null;this.renderer='webgpu';
      // flights: rendered frames ({at, done}) until the queue reports them done (busy(), audit 10.2.4 E1).
      this.flights=[];
      // Fused compute spatial pass for decoded frames (task 5), off unless options.compute: measured slower than
      // the copy pass + fragment spatial pass on the Adreno 825 (4.1 against 3.2 ms per 1280p frame in a burst)
      // and on the Iris Xe (2.55 against 2.15 ms), docs/spec4-webgpu.md.
      this.computeSpatial=options.compute===true;
      this.timestamps=device.features.has('timestamp-query');this.ext=this.timestamps?{}:null;this.pending=[];this.free=[];this.nextQuery=0;
      if(this.timestamps){this.querySet=device.createQuerySet({type:'timestamp',count:SLOTS*4});this.resolve=device.createBuffer({size:SLOTS*256,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC});}
      const entry=(binding,resource)=>({binding,visibility:GPUShaderStage.FRAGMENT|GPUShaderStage.COMPUTE,...resource});
      const tex=b=>entry(b,{texture:{sampleType:'float'}});
      this.layouts={tex:device.createBindGroupLayout({entries:[entry(0,{buffer:{type:'uniform'}}),tex(1),entry(2,{sampler:{type:'filtering'}})]}),
        ext:device.createBindGroupLayout({entries:[entry(0,{buffer:{type:'uniform'}}),entry(1,{externalTexture:{}}),entry(2,{sampler:{type:'filtering'}})]}),
        // Temporal passes: the source plus up to four more textures (multi.wgsl).
        multi:device.createBindGroupLayout({entries:[entry(0,{buffer:{type:'uniform'}}),tex(1),entry(2,{sampler:{type:'filtering'}}),tex(3),tex(4),tex(5),tex(6)]})};
      this.pipelineLayouts={tex:device.createPipelineLayout({bindGroupLayouts:[this.layouts.tex]}),ext:device.createPipelineLayout({bindGroupLayouts:[this.layouts.ext]}),
        multi:device.createPipelineLayout({bindGroupLayouts:[this.layouts.multi]})};
      this.sampler=device.createSampler({magFilter:'linear',minFilter:'linear',addressModeU:'clamp-to-edge',addressModeV:'clamp-to-edge'});
      this.dummy=device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM});
      device.lost.then(info=>this.fail(t('Dispositivo WebGPU perdido: {0}',info.message||info.reason)));
      device.addEventListener('uncapturederror',e=>this.fail(t('Erro WebGPU: {0}',String(e.error?.message||e.error).slice(0,300))));
    }
    // A failure (device lost, validation error) stops this renderer for good; the owner falls back to WebGL2.
    fail(reason){if(this.failed)return;this.failed=reason;try{this.onfail?.(reason);}catch{}}
    // GPU budget whose degrade events are logged to the diagnostics.
    newBudget(){const b=R.createBudget();b.ondegrade=(reason,revision,step)=>this.diagnostics.event('degrade',{reason,revision,step});return b;}
    // Cached shader module of a WGSL module for this source kind and output format.
    module(name,kind,format){const key=name+'|'+kind+'|'+(format||'');return this.modules[key]??=this.device.createShaderModule({code:wgsl(name,kind,format)});}
    // Compute layout of the fused spatial pass: the imported frame in, a storage texture of this format out.
    computeLayout(format){const key='extc:'+format;if(!this.pipelineLayouts[key]){const v=GPUShaderStage.COMPUTE;
      this.layouts[key]=this.device.createBindGroupLayout({entries:[{binding:0,visibility:v,buffer:{type:'uniform'}},{binding:1,visibility:v,externalTexture:{}},{binding:2,visibility:v,sampler:{type:'filtering'}},{binding:3,visibility:v,storageTexture:{access:'write-only',format}}]});
      this.pipelineLayouts[key]=this.device.createPipelineLayout({bindGroupLayouts:[this.layouts[key]]});}return key;}
    // Compiles (once) the fused spatial compute pipeline for a format and constants; returns the shared promise.
    buildCompute(format,constants){const key=this.pipelineKey('spatialCompute','ext',format,constants);
      if(this.pipelines.has(key))return Promise.resolve(this.pipelines.get(key));let job=this.jobs.get(key);if(job)return job;
      const layout=this.pipelineLayouts[this.computeLayout(format)],module=this.module('spatialCompute','ext',format);
      job=this.device.createComputePipelineAsync({layout,compute:{module,entryPoint:'cs',constants}})
        .then(p=>{this.pipelines.set(key,p);this.jobs.delete(key);return p;},e=>{this.jobs.delete(key);this.failedVariants.add(key);throw e;});
      this.jobs.set(key,job);return job;}
    // That compute pipeline if compiled, else null (starting the build unless it failed before).
    readyCompute(format,constants){const key=this.pipelineKey('spatialCompute','ext',format,constants);const p=this.pipelines.get(key);if(p)return p;
      if(!this.failedVariants.has(key))this.buildCompute(format,constants).catch(e=>console.warn('[BxWebGPU] compute pipeline failed',key,e));return null;}
    // Compute pipeline of the spatial variant for these uniforms, or the generic one while it compiles.
    computePipeline(u,format){const c=spatialConstants(R.spatialProfile(u,'highp'));return this.readyCompute(format,c)||this.readyCompute(format,{FIXED:0});}
    // Pipeline for a pass, created asynchronously. ready() returns it or null while it compiles.
    pipelineKey(name,kind,format,constants){return [name,kind,format,JSON.stringify(constants||{})].join('|');}
    // Compiles (once) the render pipeline of a pass; returns the shared promise, failures go to failedVariants.
    build(name,kind,format,constants={}){const key=this.pipelineKey(name,kind,format,constants);
      if(this.pipelines.has(key))return Promise.resolve(this.pipelines.get(key));
      let job=this.jobs.get(key);if(job)return job;
      const module=this.module(SHADER[name]||name,kind);
      job=this.device.createRenderPipelineAsync({layout:this.pipelineLayouts[kind],vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:[{format}],constants},primitive:{topology:'triangle-list'}})
        .then(p=>{this.pipelines.set(key,p);this.jobs.delete(key);return p;},e=>{this.jobs.delete(key);this.failedVariants.add(key);throw e;});
      this.jobs.set(key,job);return job;}
    // The compiled pipeline of a pass, or null while it compiles (starting the build unless it failed before).
    ready(name,kind,format,constants={}){const key=this.pipelineKey(name,kind,format,constants);const p=this.pipelines.get(key);if(p)return p;
      if(!this.failedVariants.has(key))this.build(name,kind,format,constants).catch(e=>console.warn('[BxWebGPU] pipeline failed',key,e));return null;}
    // Spatial pipeline for these uniforms: the compiled variant once ready, the generic one meanwhile (generic: true).
    spatialPipeline(u,format){const c=spatialConstants(R.spatialProfile(u,'highp')),p=this.ready('spatial','tex',format,c);return {pipeline:p||this.ready('spatial','tex',format,{FIXED:0}),variant:c,generic:!p};}
    // Pipelines of the default frame and, with options.settings, the spatial variant those settings use (audit F8).
    async warm(){const f=['rgba8unorm','rgba16float'],out=this.format,d=R.defaults,jobs=[];
      jobs.push(this.build('copy','ext','rgba8unorm'),this.build('copy','tex','rgba8unorm'),this.build('copy','tex',out));
      for(const t of f){jobs.push(this.build('spatial','tex',t,{FIXED:0}),this.build('easu','tex',t));}
      // The default frame: Spec 3 spatial variant, EASU, then casFiltered or SGSR on the canvas or a slot.
      const profile=spatialConstants(R.spatialProfile({cleanup:d.cleanup,deband:d.deband,chroma:d.chroma,detail:d.detail,antialias:d.antialias,debandTaps:4,quantize:true,selective:d.spatialMode==='selective'},'highp'));
      jobs.push(this.build('spatial','tex','rgba8unorm',profile));
      if(this.options.settings){const plan=R.framePlan(R.normalize(this.options.settings),this.budget,1920,1080,1920,1080,true);
        if(plan.spatial)jobs.push(this.build('spatial','tex',plan.quality?'rgba16float':'rgba8unorm',spatialConstants(R.spatialProfile(plan.spatial,'highp'))));}
      if(this.computeSpatial)jobs.push(this.warmCompute());
      for(const t of new Set([out,'rgba8unorm']))for(const n of ['casFiltered','cas','sgsr','rcas'])jobs.push(this.build(n,'tex',t,CONSTANTS[n]));
      await Promise.all(jobs);}
    // Compute pipelines of the fused spatial pass: the generic ones and the default variant.
    warmCompute(){const d=R.defaults,profile=spatialConstants(R.spatialProfile({cleanup:d.cleanup,deband:d.deband,chroma:d.chroma,detail:d.detail,antialias:d.antialias,debandTaps:4,quantize:true,selective:d.spatialMode==='selective'},'highp'));
      return Promise.all([this.buildCompute('rgba8unorm',{FIXED:0}),this.buildCompute('rgba16float',{FIXED:0}),this.buildCompute('rgba8unorm',profile)]);}
    // New texture for render, sampling, storage and copies; fp: rgba16float, else rgba8unorm.
    texture(w,h,fp){return this.device.createTexture({size:[w,h],format:fp?'rgba16float':'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST});}
    // Named intermediate texture of this size and precision, reallocated only when either changes.
    target(name,w,h,fp=false){this.usedTargets?.add(name);let t=this.targets[name];if(t&&t.w===w&&t.h===h&&t.fp===fp)return t;
      this.diagnostics.event('target',{name,w,h,bytes:w*h*(fp?8:4),realloc:!!t});
      t?.texture.destroy();t={w,h,fp,format:fp?'rgba16float':'rgba8unorm'};t.texture=this.texture(w,h,fp);t.view=t.texture.createView();this.targets[name]=t;return t;}
    // Uniform buffer for key (grown when needed), filled with values as f32.
    uniform(key,values){let b=this.uniforms.get(key);const size=Math.ceil(values.length/4)*16;
      if(!b||b.size<size){b?.destroy();b=this.device.createBuffer({size,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});this.uniforms.set(key,b);}
      const data=new Float32Array(size/4);data.set(values);this.device.queue.writeBuffer(b,0,data);return b;}
    // Bind group for layout kind: uniforms (or a dummy), the source resource and the linear sampler.
    bind(kind,buffer,resource){return this.device.createBindGroup({layout:this.layouts[kind],entries:[{binding:0,resource:{buffer:buffer||this.dummy}},{binding:1,resource},{binding:2,resource:this.sampler}]});}
    // Bind group of the 'multi' layout: views[0] is the source, views[1..4] t1..t4 (unused ones repeat the source).
    bindMulti(buffer,views){const entries=[{binding:0,resource:{buffer:buffer||this.dummy}},{binding:1,resource:views[0]},{binding:2,resource:this.sampler}];
      for(let i=1;i<=4;i++)entries.push({binding:i+2,resource:views[i]||views[0]});return this.device.createBindGroup({layout:this.layouts.multi,entries});}
    // Whether every temporal pipeline is compiled; the first call starts their builds (audit 10.2.4: until then the
    // frames that need them stay in WebGL2, so none is lost while they compile).
    temporalReady(){let ok=true;for(const [name,kind,format] of TEMPORAL)if(!this.ready(name,kind,format))ok=false;return ok;}
    // Records one full-screen pass. ts: {begin,end} query indices of the frame's first or last pass.
    pass(encoder,pipeline,group,view,ts){const d={colorAttachments:[{view,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]}]};
      if(ts&&(ts.begin!=null||ts.end!=null)){d.timestampWrites={querySet:this.querySet};if(ts.begin!=null)d.timestampWrites.beginningOfPassWriteIndex=ts.begin;if(ts.end!=null)d.timestampWrites.endOfPassWriteIndex=ts.end;}
      const p=encoder.beginRenderPass(d);p.setPipeline(pipeline);p.setBindGroup(0,group);p.draw(3);p.end();}
    // Encodes a list of passes; the first one writes the begin timestamp and the last one the end.
    encode(encoder,passes,q){passes.forEach((p,i)=>{const ts=q!=null&&{begin:i===0?q:null,end:i===passes.length-1?q+1:null};
      if(!p.dispatch){this.pass(encoder,p.pipeline,p.group,p.view,ts);return;}
      const d={};if(ts&&(ts.begin!=null||ts.end!=null)){d.timestampWrites={querySet:this.querySet};if(ts.begin!=null)d.timestampWrites.beginningOfPassWriteIndex=ts.begin;if(ts.end!=null)d.timestampWrites.endOfPassWriteIndex=ts.end;}
      const c=encoder.beginComputePass(d);c.setPipeline(p.pipeline);c.setBindGroup(0,p.group);c.dispatchWorkgroups(...p.dispatch);c.end();});}
    // Frame import. A decoded frame (VideoFrame, <video>) is imported without a copy (importExternalTexture)
    // and converted to RGB once, by the copy pass into the RGBA8 input: reading the external texture in every
    // tap of the spatial pass converts YUV again each time and costs more (docs/spec4-webgpu.md). Other
    // sources (canvas, ImageBitmap: tests) are copied by the queue.
    // trace (measurement only): 'import' is the external-texture copy pass, 'upload' the queue copy.
    importFrame(source,w,h,passes,trace=null,name='input'){const input=this.target(name,w,h);
      if(isFrame(source)){const ext=this.device.importExternalTexture({source});const p=this.ready('copy','ext','rgba8unorm');if(!p)return null;
        passes.push({pipeline:p,group:this.bind('ext',null,ext),view:input.view});trace?.push('import');}
      else{this.device.queue.copyExternalImageToTexture({source},{texture:input.texture},[w,h]);trace?.push('upload');}
      return input;}
    // The last pass of a frame: its pipeline for a target format and its uniform values.
    finalPass(f,format){const name=f.name,p=this.ready(name,'tex',format,CONSTANTS[name]);return p;}
    // Packed uniform values of the frame's last pass for output size w x h.
    finalValues(f,w,h){return PACK[SHADER[f.name]]({...f.uniforms,filterId:f.filterId},w,h);}
    // Output size after the GPU budget's reduction; also reconfigures the budget and reads finished timings.
    outputSize(w,h,settings){
      if(this.budget.limitMs!==settings.gpuBudget){this.resetBudget();this.budget.limitMs=settings.gpuBudget;}
      this.budget.configure(settings,h);this.poll();
      return R.outputSize(w,h,this.budget.outputFor(settings));
    }
    // Whether this renderer draws a frame with these settings: not neural restoration (WebGL2 only), nor temporal
    // until its pipelines are compiled.
    supports(rawSettings,w,h,outW,outH){const s=R.normalize(rawSettings),plan=R.framePlan(s,this.budget,w,h,outW,outH,true);return R.rendererSupports(plan)&&(!(plan.temporal>0)||this.temporalReady());}
    // First timestamp query index of a free slot, or null without timestamps or with 4 frames pending.
    nextQueries(){if(!this.timestamps||this.pending.length>=PENDING)return null;const q=(this.nextQuery%SLOTS)*4;this.nextQuery++;return q;}
    // Copies the frame's timestamps (begin/end of render, and of present when deferred) to a mappable buffer.
    collect(encoder,item){if(!item)return;const n=item.parts*2,read=this.free.pop()||this.device.createBuffer({size:32,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      // Resolve offsets must be multiples of 256: one 256-byte block per frame slot.
      const at=item.q/4*256;encoder.resolveQuerySet(this.querySet,item.q,n,this.resolve,at);encoder.copyBufferToBuffer(this.resolve,at,read,0,n*8);item.read=read;this.pending.push(item);}
    // Reads the frame's timestamps asynchronously into item.ms (GPU time in ms, null on failure).
    mapPending(item){item.read.mapAsync(GPUMapMode.READ).then(()=>{const v=new BigUint64Array(item.read.getMappedRange());let ns=0;for(let i=0;i<item.parts;i++)ns+=Number(v[i*2+1]-v[i*2]);item.read.unmap();
        item.ms=ns/1e6;item.done=true;this.free.push(item.read);},()=>{item.done=true;item.ms=null;});}
    // Monotonic clock of the in-flight ages.
    now(){return performance.now();}
    // Records a submitted frame until onSubmittedWorkDone settles (resolved or rejected, as on a lost device).
    track(){const f={at:this.now(),done:false},done=()=>{f.done=true;};this.flights.push(f);this.device.queue.onSubmittedWorkDone().then(done,done);}
    // Frames still on the GPU, sent under FLIGHT_TIMEOUT_MS ago (a wait that never settles stops counting).
    get inFlight(){const now=this.now();this.flights=this.flights.filter(f=>!f.done&&now-f.at<R.FLIGHT_TIMEOUT_MS);return this.flights.length;}
    // True with BxRestoration.MAX_IN_FLIGHT frames still on the GPU: the caller skips the next one instead of queuing it.
    busy(){return !this.failed&&this.inFlight>=R.MAX_IN_FLIGHT;}
    // Feeds finished GPU timings, in order, to the budget and diagnostics when still of the current revision.
    poll(){while(this.pending.length&&this.pending[0].done){const item=this.pending.shift();
      if(item.ms!=null&&item.ms>=0&&item.revision===this.budget.revision){this.budget.sample(item.ms,item.mode);this.diagnostics.sample(item.segment,item.ms,'timestamp');}}}
    // Draws one frame per BxRestoration.framePlan to the canvas or a named slot; false when it cannot (yet).
    render(source,outW,outH,rawSettings,time,diagnostic=false,outputTarget=null,deferFinal=false){
      if(this.failed)return false;
      const s=R.normalize(rawSettings),w=source.videoWidth||source.displayWidth||source.width,h=source.videoHeight||source.displayHeight||source.height;
      if(!w||!h)return false;
      if(this.budget.limitMs!==s.gpuBudget){this.resetBudget();this.budget.limitMs=s.gpuBudget;}
      this.budget.configure(s,h);this.poll();
      const plan=R.framePlan(s,this.budget,w,h,outW,outH,this.floatTargets,diagnostic);
      if(!R.rendererSupports(plan))return false;
      this.effective=R.planEffective(plan,s,this.budget);
      const revision=this.budget.revision,segment=this.diagnostics.active?this.diagnostics.frame(R.segmentConfig(s,this.budget,w,h,outW,outH,revision,diagnostic,this.floatTargets,'webgpu'),performance.now()):null;
      // trace: the pass names of this frame for the measurement (same vocabulary as WebGL2), only while recording.
      this.usedTargets=new Set();const passes=[],trace=segment?[]:null;
      try{
        // A decoded frame with spatial filters: the fused compute pass reads it directly (no input copy).
        let input=null,src=null;
        const temporal=plan.temporal>0;if(temporal)this.inputIndex=(this.inputIndex||0)^1;const inputName=this.inputIndex?'input1':'input';
        if(plan.spatial&&this.computeSpatial&&isFrame(source)&&!temporal){const t=this.target('spatial',w,h,plan.quality),p=this.computePipeline(plan.spatial,t.format);
          if(p){const ext=this.device.importExternalTexture({source}),layout=this.layouts[this.computeLayout(t.format)];
            const group=this.device.createBindGroup({layout,entries:[{binding:0,resource:{buffer:this.uniform('spatial',PACK.spatial(plan.spatial))}},{binding:1,resource:ext},{binding:2,resource:this.sampler},{binding:3,resource:t.view}]});
            passes.push({pipeline:p,group,dispatch:[Math.ceil(w/32),Math.ceil(h/32)]});src=t;trace?.push('spatialCompute');}}
        if(!src){input=this.importFrame(source,w,h,passes,trace,inputName);if(!input)return false;src=input;}
        if(plan.spatial&&src===input){const t=this.target('spatial',w,h,plan.quality),{pipeline,generic}=this.spatialPipeline(plan.spatial,t.format);if(!pipeline)return false;
          passes.push({pipeline,group:this.bind('tex',this.uniform('spatial',PACK.spatial(plan.spatial)),src.view),view:t.view});src=t;
          trace?.push(generic?'spatial':'spatial@'+R.spatialKey(R.spatialProfile(plan.spatial,'highp')));}
        // Temporal as in WebGL2 (audit 10.2.4): quarter-size raw frames, scene cut, motion field, then the blend with the
        // history (ping-pong, rgba16float). The previous raw frame is the other input texture: no copy.
        if(temporal){const qw=Math.max(1,Math.ceil(w/4)),qh=Math.max(1,Math.ceil(h/4)),index=(this.historyIndex||0)^1;
          const p=TEMPORAL.slice(0,4).map(([n,k,f])=>this.ready(n,k,f));if(p.some(x=>!x))return false;
          const low=this.target('low'+index,qw,qh),prevLow=this.target('low'+(index^1),qw,qh),history=this.target('history'+(index^1),w,h,true);
          const prevRaw=this.target(this.inputIndex?'input':'input1',w,h),valid=R.historyValid(this.previous,time,w,h),cut=this.target('cut',1,1);
          const motion=this.target('motion',Math.max(1,Math.ceil(w/16)),Math.max(1,Math.ceil(h/16))),out=this.target('history'+index,w,h,true);
          passes.push({pipeline:p[0],group:this.bind('tex',this.uniform('downsample',PACK.downsample(null,qw,qh)),input.view),view:low.view});
          passes.push({pipeline:p[1],group:this.bindMulti(null,[low.view,prevLow.view]),view:cut.view});
          passes.push({pipeline:p[2],group:this.bindMulti(this.uniform('motion',PACK.motion({validHistory:valid},motion.w,motion.h)),[low.view,prevLow.view,cut.view,input.view,prevRaw.view]),view:motion.view});
          passes.push({pipeline:p[3],group:this.bindMulti(this.uniform('temporal',PACK.temporal({temporal:valid?plan.temporal:0})),[src.view,history.view,motion.view]),view:out.view});
          src=out;this.historyIndex=index;trace?.push('downsample','cut','motion','temporal');}
        this.previous=temporal?{time,w,h}:null;
        if(plan.antialias>0){const t=this.target('aa',w,h,plan.quality),p=this.ready('antialias','tex',t.format);if(!p)return false;
          passes.push({pipeline:p,group:this.bind('tex',this.uniform('antialias',PACK.antialias({amount:plan.antialias})),src.view),view:t.view});src=t;trace?.push('antialias');}
        if(plan.scaler==='easu'){const t=this.target('scaled',outW,outH,plan.quality),p=this.ready('easu','tex',t.format);if(!p)return false;
          passes.push({pipeline:p,group:this.bind('tex',this.uniform('easu',PACK.easu(null,outW,outH)),src.view),view:t.view});src=t;trace?.push('easu');}
        const final=plan.final,q=this.nextQueries();
        const item=q==null?null:{q,parts:1,mode:s.mode,revision,segment};
        const encoder=this.device.createCommandEncoder();
        if(outputTarget&&deferFinal){
          const old=this.targets[outputTarget];if(old)this.flushSlot(old);
          // The history and the inputs are read again by the next frame: never handed to a slot.
          const owner=src===input?null:Object.keys(this.targets).find(k=>this.targets[k]===src&&!k.startsWith('paced')&&!k.startsWith('history')&&!k.startsWith('input'));
          let slot;
          if(owner){slot=src;this.targets[outputTarget]=slot;if(old)this.targets[owner]=old;else delete this.targets[owner];this.usedTargets.add(outputTarget);}
          else{slot=this.target(outputTarget,w,h,src!==input);const p=this.ready('copy','tex',slot.format);if(!p)return false;passes.push({pipeline:p,group:this.bind('tex',null,src.view),view:slot.view});trace?.push('copy');}
          slot.final={...final,w:outW,h:outH};slot.pendingQuery=item;
          if(passes.length)this.encode(encoder,passes,item?.q);else if(item)item.empty=true;
          trace?.push(final.name+(final.filterId?'#'+final.filterId:'')+'@present');
        }else{
          const t=outputTarget?this.target(outputTarget,outW,outH):null,format=t?t.format:this.format,p=this.finalPass(final,format);if(!p)return false;
          passes.push({pipeline:p,group:this.bind('tex',this.uniform('final:'+(outputTarget||''),this.finalValues(final,outW,outH)),src.view),view:t?t.view:this.canvasView()});
          this.encode(encoder,passes,item?.q);this.collect(encoder,item);trace?.push(final.name+(final.filterId?'#'+final.filterId:''));
        }
        this.device.queue.submit([encoder.finish()]);this.track();if(item?.read)this.mapPending(item);
        if(segment)this.diagnostics.passes(segment,trace.join(','),final);
        // Audit C09: the frame's ticket, closed by present() or a discarded slot when deferred or paced.
        const ticket=segment?this.diagnostics.rendered(segment,!!(outputTarget&&deferFinal),!outputTarget):null;
        if(outputTarget){const t=this.targets[outputTarget];if(t)t.ticket=ticket;}else this.lastPresented=ticket;
        this.frames++;return true;
      }finally{
        for(const [name,t] of Object.entries(this.targets))if(!this.usedTargets.has(name)&&!name.startsWith('paced')){t.texture.destroy();delete this.targets[name];}
        this.usedTargets=null;
      }
    }
    // View of the canvas texture for this task, kept for read('canvas').
    canvasView(){this.canvasTexture=this.context.getCurrentTexture();return this.canvasTexture.createView();}
    // A slot leaving the pacer without being presented: its render() time still counts.
    flushSlot(t){const item=t.pendingQuery;t.pendingQuery=null;t.final=null;this.diagnostics.discarded(t.ticket);t.ticket=null;
      if(item&&!item.empty){const e=this.device.createCommandEncoder();this.collect(e,item);this.device.queue.submit([e.finish()]);this.mapPending(item);}}
    // Shows a frame stored by render(...,outputTarget): the deferred last pass, or a copy, on the canvas.
    present(name){const t=this.targets[name];if(!t||this.failed)return false;
      const encoder=this.device.createCommandEncoder(),view=this.canvasView();
      if(t.final){let item=t.pendingQuery;t.pendingQuery=null;const p=this.finalPass(t.final,this.format);if(!p)return false;
        const group=this.bind('tex',this.uniform('present',this.finalValues(t.final,t.final.w,t.final.h)),t.view);
        // The render() passes wrote queries q, q+1; this pass writes q+2, q+3 (or q, q+1 when render() drew nothing).
        let q=null;if(item){if(item.empty){item.empty=false;q=item.q;}else{q=item.q+2;item.parts=2;}}
        this.pass(encoder,p,group,view,q!=null&&{begin:q,end:q+1});this.collect(encoder,item);
        this.device.queue.submit([encoder.finish()]);if(item?.read)this.mapPending(item);}
      else{const p=this.ready('copy','tex',this.format);if(!p)return false;this.pass(encoder,p,this.bind('tex',null,t.view),view);this.device.queue.submit([encoder.finish()]);}
      this.diagnostics.presented(t.ticket);this.lastPresented=t.ticket;return true;}
    // Pixels of a target or of the canvas texture of this task, as WebGL2's readPixels would return them
    // (RGBA, bottom row first): for regression tests and benches.
    async read(name){const t=name==='canvas'?{texture:this.canvasTexture,w:this.canvasTexture.width,h:this.canvasTexture.height,format:this.format}:this.targets[name];
      const w=t.w,h=t.h,fp=t.format==='rgba16float',bpp=fp?8:4,row=Math.ceil(w*bpp/256)*256,buf=this.device.createBuffer({size:row*h,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      const e=this.device.createCommandEncoder();e.copyTextureToBuffer({texture:t.texture},{buffer:buf,bytesPerRow:row},[w,h]);this.device.queue.submit([e.finish()]);
      await buf.mapAsync(GPUMapMode.READ);const src=new Uint8Array(buf.getMappedRange()),out=new Uint8Array(w*h*4),bgra=t.format==='bgra8unorm';
      if(fp){const half=new Uint16Array(buf.getMappedRange());const f16=x=>{const s=x&0x8000?-1:1,e=(x>>10)&31,m=x&1023;return s*(e?Math.pow(2,e-15)*(1+m/1024):Math.pow(2,-14)*m/1024);};
        for(let y=0;y<h;y++)for(let x=0;x<w;x++)for(let c=0;c<4;c++)out[((h-1-y)*w+x)*4+c]=Math.round(Math.min(1,Math.max(0,f16(half[(y*row/2)+x*4+c])))*255);}
      else for(let y=0;y<h;y++){const a=src.subarray(y*row,y*row+w*4),o=(h-1-y)*w*4;out.set(a,o);if(bgra)for(let x=0;x<w;x++){const i=o+x*4,r=out[i];out[i]=out[i+2];out[i+2]=r;}}
      buf.unmap();buf.destroy();return out;}
    // Drops the paced slots; with keepTargets, flushes their timings and keeps the textures.
    releasePaced(keepTargets=false){for(const [name,t] of Object.entries(this.targets))if(name.startsWith('paced')){
      if(keepTargets){this.flushSlot(t);continue;}
      t.pendingQuery=null;this.diagnostics.discarded(t.ticket);t.texture.destroy();delete this.targets[name];}}
    // Clears the previous frame (temporal history).
    resetHistory(){this.previous=null;}
    // New GPU budget: drops pending timings and the history.
    resetBudget(){for(const t of Object.values(this.targets))t.pendingQuery=null;this.pending=[];this.budget=this.newBudget();this.resetHistory();}
    // Frees every texture and buffer and the device, and unconfigures the canvas.
    destroy(){for(const t of Object.values(this.targets))t.texture.destroy();this.targets={};for(const b of this.uniforms.values())b.destroy();this.uniforms.clear();
      this.querySet?.destroy();this.resolve?.destroy();this.dummy?.destroy();this.onfail=null;try{this.context.unconfigure();}catch{}this.device.destroy();}
  }
  // {vendor, architecture, description} of an adapter: the key of BxRestoration.AUTO_WEBGPU and the measurement's renderer.
  const info=adapter=>adapter.info?{vendor:adapter.info.vendor,architecture:adapter.info.architecture,description:adapter.info.description}:{};
  // Adapter info without a device or pipelines (the 'auto' probe); null without WebGPU or an adapter.
  async function probe(options={}){if(!navigator.gpu)return null;const adapter=await navigator.gpu.requestAdapter({powerPreference:options.powerPreference||'high-performance'});return adapter?info(adapter):null;}
  // Adapter, device (with timestamp-query when offered) and the pipelines of the default frame, before any
  // frame is drawn: creating a pipeline can take close to a second on the Adreno 825.
  async function create(canvas,options={}){
    // unavailable: no WebGPU here (no API, adapter or device), as opposed to a failure of this renderer.
    const unavailable=m=>Object.assign(new Error(m),{unavailable:true});
    if(!navigator.gpu)throw unavailable(t('WebGPU indisponível'));
    const adapter=await navigator.gpu.requestAdapter({powerPreference:options.powerPreference||'high-performance'});if(!adapter)throw unavailable(t('Sem adaptador WebGPU'));
    const requiredFeatures=['timestamp-query'].filter(f=>adapter.features.has(f)&&options.timestamps!==false);
    let device;try{device=await adapter.requestDevice({requiredFeatures});}catch(e){throw unavailable(t('Sem dispositivo WebGPU: {0}',e.message||e));}
    const context=canvas.getContext('webgpu');if(!context){device.destroy();throw new Error(t('Canvas sem contexto WebGPU'));}
    const format=options.format||navigator.gpu.getPreferredCanvasFormat();
    context.configure({device,format,alphaMode:'opaque',usage:GPUTextureUsage.RENDER_ATTACHMENT|(options.readable?GPUTextureUsage.COPY_SRC:0)});
    const engine=new GpuEngine(device,context,format,options);engine.adapter=info(adapter);
    const t0=performance.now();try{await engine.warm();}catch(e){engine.destroy();throw e;}engine.warmMs=performance.now()-t0;
    if(engine.failed){const r=engine.failed;engine.destroy();throw new Error(r);}
    return engine;
  }
  globalThis.BxWebGPU={create,probe,GpuEngine,spatialConstants,supported:()=>!!globalThis.navigator?.gpu};
})();

/* BEGIN FRAME PACING */
// Keep the upstream source intact. Apply the cap to every canvas renderer.
(() => {
 const proto=BaseCanvasPlayer.prototype;
 proto.setTargetFps=function(target){
  this.targetFps=target;
  this.frameInterval=target>0?1000/target:0;
  this.bxNextFrameAt=null;
 };
 proto.shouldDraw=function(){
  if(this.targetFps>=60)return true;
  if(this.targetFps<=0)return false;
  const now=performance.now(),interval=this.frameInterval;
  if(this.bxNextFrameAt==null||now-this.bxNextFrameAt>interval){
   // Start immediately, and discard old deadlines after a long interruption.
   this.bxNextFrameAt=now+interval;
   return true;
  }
  // A small scheduling tolerance accepts early callbacks without moving the
  // next deadline. The cap stays at its requested average instead of drifting.
  if(now<this.bxNextFrameAt-2)return false;
  this.bxNextFrameAt+=interval;
  return true;
 };
})();
/* END FRAME PACING */

// Better xCloud adapter for the shared restoration engine: rendering, frame timing, stream telemetry
// and the window.BxImageFilter API read by the panel (panel.js) and the in-game HUD (hud.js).
(() => {
 const t=globalThis.BxI18n?.t||((s,...a)=>s.replace(/\{(\d)\}/g,(m,i)=>a[i]??m));
 // v9 has measured defaults; a new key keeps v8.x saved values from overriding them.
 const key='BxImageFilter.v9';let saved;try{saved=JSON.parse(localStorage.getItem(key));}catch{}
 // Spec 3 changed the defaults (sharpness 2, no Compression/Detail, Debanding 60%). A user still on the
 // untouched v9 defaults moves to the new ones once; anything customised stays. 'Padrão v9' brings them back.
 try{if(saved&&typeof saved==='object'&&!localStorage.getItem('BxImageFilter.spec3')){const v9=BxRestoration.presets.v9.values;
  if(Object.entries(v9).every(([k,v])=>saved[k]===undefined||saved[k]===v))for(const k of ['sharpness','cleanup','deband','detail'])delete saved[k];}
  localStorage.setItem('BxImageFilter.spec3','1');}catch{}
 const settings=BxRestoration.normalize(saved);
 // Native image controls own sharpening; removed experimental color overrides stay neutral.
 settings.contrast=1;settings.saturation=1;settings.shadows=0;
 const status={mode:'waiting',frames:0,lastFrame:0,resolution:'',error:'',gpuP95:null,measurement:'cadence',adaptation:'',neural:'off',fps:null,fpsTreated:null,fpsShown:null,
  // Display intervals (ms) of the last ~8 s at 30 FPS, oldest first: the HUD's pacing graph.
  intervals:[],intervalsTotal:0,net:null,warnings:[],adaptive:null,capture:{active:false,frames:0,reason:''},
  // GPU time estimate {p50, p95, count} from fences when the browser has no GPU timer (see Engine.startFence).
  gpuEstimate:null,
  // Fence trend above 1.5 frame intervals for 3 windows (Engine budget.fenceTrend): a warning only.
  gpuTrend:false,
  // desynchronized attribute of the current canvas context (null before the first player).
  desynchronized:null,
  // Renderer (Spec 4): the setting, the one drawing now, its state (webgl2, starting, webgpu, fallback) and why.
  // probe: {vendor, architecture} of the WebGPU adapter for the 'auto' choice (BxRestoration.autoRenderer), null
  // until a WebGPU engine is created or, while AUTO_WEBGPU names a GPU, the adapter is probed once.
  renderer:{setting:settings.renderer,active:'webgl2',state:'webgl2',reason:'',adapter:null,timestamps:null,warmMs:null,probe:null},
  // play.xbox.com (BxPlayStream.info): the stream settings, what the last session asked of the server and whether the
  // site's decoding time is being capped (capActive); null on the Better xCloud build.
  stream:null,
  // Real refresh rate of the panel right now (Android app bridge, Display.getRefreshRate); null in a browser.
  panelHz:null,
  // Whole-GPU load in percent from the Android app (Adreno sysfs), null when the system does not let the app read it.
  gpuBusy:null,
  // Audit C02: what the last frame really ran (BxRestoration.planEffective: strengths after the compression adaptation
  // and the GPU budget, the AA path, requested values and the budget's cuts) and every reduction of the current
  // budget in order ({step, reason, revision, source}); status.adaptation is only the last reason.
  effective:null,cuts:[],
  // Audit 10.2.4 E1: frames left untreated because two were still on the GPU (engine.busy), since the page loaded.
  busySkipped:0};
 let activeEngine=null,activePlayer=null;
 // Physical pixels the video occupies on screen. The canvas CSS box is fixed by Better
 // xCloud (object-fit contain), so this does not depend on the canvas backing size.
 // Without layout yet, fall back to the display/HDMI mode height.
 function displayHeight(player,w,h){
  const dpr=window.devicePixelRatio||1,rect=player?.$canvas?.getBoundingClientRect?.();
  if(rect&&rect.width>0&&rect.height>0&&w&&h)return Math.round(Math.min(rect.height,rect.width*h/w)*dpr);
  return Math.round((screen?.height||0)*dpr);
 }
 // displayHeight at most every 500 ms per player, at once for a new video size or after the canvas box changes
 // (ResizeObserver): getBoundingClientRect can force a synchronous layout inside the frame callback after each HUD or
 // panel write (audit 10.2.4).
 function shownHeight(player,w,h){const now=performance.now(),c=player.bxShown;
  if(!player.bxResize&&typeof ResizeObserver==='function'&&player.$canvas instanceof Element){player.bxResize=new ResizeObserver(()=>{player.bxShown=null;});player.bxResize.observe(player.$canvas);}
  if(c&&c.w===w&&c.h===h&&now-c.at<500)return c.value;player.bxShown={w,h,at:now,value:displayHeight(player,w,h)};return player.bxShown.value;}
 // Settings that do not change the processed image keep the GPU adaptation.
 // streamResolution and preventDrops (play.xbox.com) apply to the next stream: no GPU adaptation reset either.
 const LIVE_KEYS=new Set(['mode','smoothing','hud','hudPosition','desynchronized','renderer','streamResolution','preventDrops']);
 // Bumped by every capture/Fluidez change: a failed direct capture is retried after the user changes either.
 let captureEpoch=0;
 // Bumped by every renderer change: a WebGPU renderer that failed is tried again only after it.
 let rendererEpoch=0;
 const api=window.BxImageFilter={settings,status,diagnostic:false,panelOpen:false,presets:BxRestoration.presets,
  // Restores the treatment; the HUD choice is a display preference and stays, and so do the stream settings.
  reset(){const {hud,hudPosition,streamResolution,preventDrops}=settings;Object.assign(settings,BxRestoration.defaults,{hud,hudPosition,streamResolution,preventDrops});persist();api.diagnostic=false;activeEngine?.resetBudget();if(activePlayer){activePlayer.bxReferenceFps=null;activePlayer.bxTimes=[];activePlayer.bxCadenceMark=performance.now();}},
  // Explicit override of the automatic reduction (audit C02): turns back on everything the GPU budget cut, keeping the
  // settings. The budget measures again from scratch and may cut again if the GPU stays over the limit.
  restoreBudget(){const player=activePlayer;if(!activeEngine)return false;if(player){player.bxEngine?.resetBudget();player.bxGpu?.engine?.resetBudget();}else activeEngine.resetBudget();
   status.adaptation='';status.cuts=[];if(player){player.bxReferenceFps=null;player.bxTimes=[];player.bxCadenceMark=performance.now();}return true;},
  // Unchanged values are ignored: the gamepad repeats a held direction ~10 times a second, even at the ends.
  update(patch){const changed=Object.keys(patch).filter(k=>settings[k]!==patch[k]);if(!changed.length)return;
   Object.assign(settings,patch);if(changed.includes('capture')||changed.includes('fluidity'))captureEpoch++;if(changed.includes('renderer'))rendererEpoch++;if(changed.some(k=>!LIVE_KEYS.has(k)))activeEngine?.resetBudget();persist(true);},
  // Applies the values of a named preset (BxRestoration.presets) through update().
  applyPreset(name){const p=BxRestoration.presets[name];if(p)api.update({...p.values});},
  // Name of the preset the current settings match (BxRestoration.presetOf).
  preset:()=>BxRestoration.presetOf(settings),
  // Better xCloud keeps stream.*, server.* and userAgent.* as global prefs; video.* per stream/game.
  nativePref(k){try{if(/^(stream|server|userAgent)\./.test(k))return typeof getGlobalPref==='function'?getGlobalPref(k):undefined;return typeof getStreamPref==='function'?getStreamPref(k):undefined;}catch{return undefined;}},
  // True while a frame was treated in the last 2.5 s.
  get active(){return !!status.lastFrame&&Date.now()-status.lastFrame<2500;},
  // Whether direct capture can run here (MediaStreamTrackProcessor and VideoFrame exist).
  directSupported:()=>typeof MediaStreamTrackProcessor==='function'&&typeof VideoFrame==='function',
  // The measurement (diagnostics) belongs to the player and is shared by its two renderers, so a renderer
  // change during a recording only starts a new segment (config.renderer); the metadata names the renderer
  // drawing when the recording started.
  async startMeasurement(){const player=activePlayer,video=player?.$video;if(!activeEngine)return false;
   const initial=await BxRestoration.captureVideoStats(video,peer());const engine=activeEngine;if(!engine||activePlayer!==player)return false;
   const sc=globalThis.screen;
   const gpu=engine.renderer==='webgpu',glEngine=player.bxEngine,gl=glEngine?.gl;
   // The unmasked GPU (WEBGL_debug_renderer_info, when the browser exposes it; 'WebKit WebGL' otherwise), the
   // spatial precision profile and whether variants compile in parallel: what the Poco cannot say otherwise.
   let unmasked=null;try{const dbg=gl?.getExtension('WEBGL_debug_renderer_info');if(dbg)unmasked={renderer:gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)??null,vendor:gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)??null};}catch{}
   engine.diagnostics.start({userAgent:navigator.userAgent,renderer:gpu?'WebGPU '+[engine.adapter?.vendor,engine.adapter?.architecture].filter(Boolean).join(' '):engine.gl.getParameter(engine.gl.RENDERER),api:gpu?'webgpu':'webgl2',timer:!!engine.ext,gpuMethod:engine.ext?(gpu?'timestamp':'timer'):engine.fenceTiming?'fence':null,floatTargets:engine.floatTargets,
    gpu:unmasked,spatialPrecision:glEngine?.spatialPrecision??null,parallelCompile:!!glEngine?.parallelCompile,warmMs:glEngine?.warmMs??null,
    screen:{width:sc?.width??null,height:sc?.height??null,dpr:window.devicePixelRatio??null,refreshPref:androidCall('getRefreshRate')},app:androidCall('getAppInfo'),
    betterXcloud:nativePrefs(),capture:{...status.capture},smoothing:status.smoothing??null,initial});
   const id=engine.diagnostics.startedAt;measureRefresh().then(hz=>{if(engine.diagnostics.startedAt===id)engine.diagnostics.annotate({refreshMeasuredHz:hz});});
   return true;},
  // True while the active engine's diagnostics are recording.
  get measuring(){return !!activeEngine?.diagnostics.active;},
  // Stops the recording and saves the JSON. A recording without any treated frame (no segments) is not
  // saved: the report comes back with saved false, so the panel can say why there is no file.
  async exportMeasurement(){const engine=activeEngine,player=activePlayer;if(!engine)return null;player?.bxEngine?.poll();player?.bxGpu?.engine?.poll();engine.diagnostics.stop();
   const report=engine.diagnostics.report();report.final=await BxRestoration.captureVideoStats(player?.$video,peer());report.net=status.net;
   report.status={fpsTreated:status.fpsTreated,fpsShown:status.fpsShown,capture:status.capture,fluidity:status.fluidity??null,adaptive:status.adaptive,smoothing:status.smoothing??null,pacing:status.pacing??null,origin:status.origin??null,gpuP95:status.gpuP95,gpuEstimate:status.gpuEstimate,measurement:status.measurement,neural:status.neural,
    adaptation:status.adaptation,cuts:status.cuts,effective:status.effective,busySkipped:status.busySkipped,display:status.display??null,panelHz:status.panelHz,resolution:status.resolution,renderer:{...status.renderer},stream:status.stream,warnings:status.warnings.map(w=>w.text)};
   const saved=report.segments.length>0;if(saved)BxRestoration.downloadReport(report);
   report.saved=saved;return report;},
  // Clipboard: the Android app's bridge first (its WebView may deny navigator.clipboard).
  async copyText(text){try{if(window.BxAndroid?.copyText?.(text))return true;}catch{}try{await navigator.clipboard.writeText(text);return true;}catch{return false;}},
  // Configuration summary to paste in a support conversation (no account data).
  configText(){const native=nativePrefs();
   const o=status.origin,round=v=>typeof v==='number'?Math.round(v*10)/10:v;
   return JSON.stringify({build:globalThis.BxBuild?.version,app:window.BxAndroid?.getAppInfo?.()??null,screen:`${screen.width}×${screen.height} @${window.devicePixelRatio}`,
    status:{resolution:status.resolution,stream:status.stream,panelHz:status.panelHz,fps:round(status.fps),fpsShown:round(status.fpsShown),fpsTreated:round(status.fpsTreated),gpuP95:status.gpuP95,gpuEstimate:status.gpuEstimate,measurement:status.measurement,adaptation:status.adaptation,cuts:status.cuts.map(c=>c.reason),effective:status.effective,neural:status.neural,smoothing:status.smoothing,fluidity:status.fluidity,capture:status.capture,adaptive:status.adaptive},
    pacing:status.pacing&&{meanMs:round(status.pacing.meanMs),deviationMs:round(status.pacing.deviationMs),p95Ms:round(status.pacing.p95Ms),hitches:status.pacing.hitches},
    origin:o&&{server:o.server&&[round(o.server.meanMs),round(o.server.deviationMs)],arrival:o.arrival&&[round(o.arrival.meanMs),round(o.arrival.deviationMs)],missed:o.missed,presented:o.presented},
    net:status.net&&Object.fromEntries(Object.entries(status.net).map(([k,v])=>[k,k==='bitsPerPixel'&&typeof v==='number'?Math.round(v*1000)/1000:round(v)])),warnings:status.warnings.map(w=>w.text),
    preset:api.preset(),treatment:BxRestoration.normalize(settings),betterXcloud:native},null,1);},
 };
 // Better xCloud settings that shape the stream, for the configuration summary and the measurement.
 function nativePrefs(){const native={};for(const k of ['stream.video.resolution','stream.video.codecProfile','stream.video.maxBitrate','stream.video.preventResolutionDrops','server.region','server.bypassRestriction','userAgent.profile','video.player.type','video.processing','video.processing.mode','video.processing.sharpness','video.maxFps','video.player.powerPreference'])native[k]=api.nativePref(k)??null;return native;}
 // Calls the Android app bridge method name (window.BxAndroid); null outside the app or on error.
 function androidCall(name){try{const v=window.BxAndroid?.[name]?.();return v===undefined?null:v;}catch{return null;}}
 // Display refresh rate from 30 animation frames (median interval); null when the page is hidden.
 function measureRefresh(){return new Promise(resolve=>{const times=[],timer=window.setTimeout(()=>resolve(null),2000);
  // rAF callback: collects 31 timestamps, then resolves the median-interval refresh rate in Hz.
  const step=t=>{times.push(t);if(times.length<31){window.requestAnimationFrame(step);return;}
   const d=times.slice(1).map((v,i)=>v-times[i]).sort((a,b)=>a-b),m=d[d.length>>1];window.clearTimeout(timer);resolve(m>0?Math.round(10000/m)/10:null);};
  window.requestAnimationFrame(step);});}
 // Applies smoothing at once; the storage write is grouped (deferred=true) while a control is being moved.
 let saveTimer=0;
 // Writes the normalized settings to localStorage now.
 function save(){saveTimer=0;try{localStorage.setItem(key,JSON.stringify(BxRestoration.normalize(settings)));}catch{}}
 // Saves the settings (after 400 ms when deferred) and reapplies smoothing at once.
 function persist(deferred){window.clearTimeout(saveTimer);if(deferred)saveTimer=window.setTimeout(save,400);else save();smoothingTick();}
 // Follow the connection independently of the renderer and whether the menu is open.
 const peer=()=>typeof STATES==='undefined'?null:STATES.currentStream?.peerConnection;
 let smoothingPeer=null,smoothingTimer=null;
 // Restores the browser's own buffering on the last peer connection and forgets it.
 function releaseSmoothing(){try{BxRestoration.applySmoothing(smoothingPeer,0);}catch{}smoothingPeer=null;}
 // Applies the smoothing buffer target to the current peer connection; result in status.smoothing.
 function smoothingTick(){
  const current=peer();if(current!==smoothingPeer){releaseSmoothing();smoothingPeer=current;}
  try{status.smoothing=BxRestoration.applySmoothing(current,settings.smoothing);}
  catch{status.smoothing={state:'error',requestedMs:settings.smoothing};}
 }
 // Stream telemetry for the panel, the HUD and the compression-adaptive treatment: one getStats per
 // second, only while one of them needs it.
 let telemetryBusy=false,lastRtp=null,telemetryPeer=null,telemetryIdentity=null,bppSamples=[];
 // One getStats round: status.net, compression adaptation, measurement timeline, then warnings.
 async function pollTelemetry(){
  const pc=peer();
  // A new session starts from scratch: no deltas or QP level carried over from the previous game.
  if(pc!==telemetryPeer){telemetryPeer=pc;lastRtp=null;telemetryIdentity=null;status.net=null;status.adaptive=null;bppSamples=[];}
  if(!pc?.getStats||telemetryBusy||!(api.panelOpen||settings.hud!=='off'||settings.adaptive||api.measuring||activeEngine&&!activeEngine.ext)){updateWarnings();return;}
  telemetryBusy=true;
  try{let rtp=null,rtt=null;const stats=await BxRestoration.readStats(pc);
   if(peer()!==pc)return;
   stats.forEach(item=>{if(item.type==='inbound-rtp'&&item.kind==='video')rtp=item;
    if(item.type==='candidate-pair'&&item.nominated&&item.state==='succeeded'&&Number.isFinite(item.currentRoundTripTime))rtt=item.currentRoundTripTime*1000;});
   const info=rtp&&stats.get?.(rtp.codecId),profile=BxRestoration.h264Profile(info?.sdpFmtpLine);
   const codec=info?.mimeType?info.mimeType.replace('video/','')+(profile?' '+profile:''):null;
   // Audit C08: a new inbound stream (id, SSRC), codec or frame size starts the deltas and the compression estimate
   // over, so neither the QP mean nor the bit-per-pixel window of another stream carries over.
   const identity=rtp?[rtp.id,rtp.ssrc,info?.mimeType??'',rtp.frameWidth??'',rtp.frameHeight??''].join('|'):null;
   if(identity!==null&&identity!==telemetryIdentity){if(telemetryIdentity!==null){lastRtp=null;bppSamples=[];status.adaptive=null;}telemetryIdentity=identity;}
   const d=BxRestoration.decoderSummary(lastRtp,rtp?{...rtp,codec}:null),q=BxRestoration.streamSummary(lastRtp,rtp);lastRtp=rtp;
   status.net=d&&{codec:d.codec,profile,fpsReceived:d.fps,decoder:d.kind,implementation:d.implementation,decodeMs:d.dtMs,bufferMs:d.jitterMs,rttMs:rtt,...q};
   // The QP scale (0-51) and the level calibration are H.264's: another codec (VP9/AV1 use 0-255) is estimated
   // from the bits per pixel instead. Without codec information the stream is xCloud's H.264.
   const h264=!info?.mimeType||/h264/i.test(info.mimeType);
   if(h264&&Number.isFinite(rtp?.qpSum))adaptToCompression(q?.qp??null,q?.frames??0);else adaptToBitrate(q?.bitsPerPixel??null,q?.frames??0);
   const diag=activeEngine?.diagnostics;
   if(diag?.active&&d)diag.timeline({fpsReceived:d.fps,fpsTreated:api.active?status.fpsTreated:null,fpsShown:api.active?status.fpsShown:null,bitrateMbps:q?.bitrateMbps,lossPct:q?.lossPct,rttMs:rtt,decodeMs:d.dtMs,bufferMs:d.jitterMs,
    qp:q?.qp,bitsPerPixel:q?.bitsPerPixel,level:status.adaptive?.level,gpuMs:status.gpuP95??status.gpuEstimate?.p95,waitMs:status.fluidity?.extraMs,
    decoderDropped:q?.framesDropped,freezes:q?.freezes,capture:activePlayer?.bxDirect?.rendered>0?'direct':'video',
    // Source size, physical video height on screen and the refresh rate asked of the app (audit F10).
    width:q?.width,height:q?.height,display:status.display,refreshHz:androidCall('getRefreshRate'),panelHz:status.panelHz,gpuBusy:status.gpuBusy});
  }catch{status.net=null;}finally{telemetryBusy=false;updateWarnings();}
 }
 // The quantizer level moves the treatment only after a sustained change: an exponential mean of
 // the per-second QP, weighted by the frames behind each sample (a 2-frame keyframe second after a
 // stall barely counts), and a new level only when it moves by two steps (0.2) or more (no pumping).
 function adaptToCompression(qp,frames){
  if(!Number.isFinite(qp)||!(frames>0))return;
  const a=status.adaptive,weight=.3*Math.min(1,frames/30),mean=a?.qpMean==null?qp:a.qpMean*(1-weight)+qp*weight,target=BxRestoration.compressionLevel(mean);
  // Levels are multiples of 0.1: compare against 0.15, since 1.0-0.8 is 0.19999… in floating point.
  const level=a?.level==null||Math.abs(target-a.level)>.15?target:a.level;
  status.adaptive={source:'qp',qp,qpMean:mean,level,scales:BxRestoration.compressionScales(level)};
 }
 // Without the QP (Android WebView), the bits per pixel of the last minute: their 80th percentile, so
 // quiet scenes (few bits at a low QP) do not read as heavy compression. Seconds with under 10 frames
 // (stalls) are skipped; the first estimate needs 5 seconds. Same hysteresis as the QP.
 function adaptToBitrate(bpp,frames){
  if(!Number.isFinite(bpp)||!(bpp>0)||!(frames>=10))return;
  // Samples expire after a minute of stream time (audit C08): a stall or a hidden page does not keep old seconds.
  const now=Date.now();bppSamples.push({at:now,bpp});while(bppSamples.length>60||bppSamples.length&&now-bppSamples[0].at>60000)bppSamples.shift();if(bppSamples.length<5)return;
  const sorted=bppSamples.map(e=>e.bpp).sort((a,b)=>a-b),p80=sorted[Math.ceil(sorted.length*.8)-1],qp=BxRestoration.qpFromBitsPerPixel(p80),target=BxRestoration.compressionLevel(qp);
  const a=status.adaptive,level=a?.level==null||Math.abs(target-a.level)>.15?target:a.level;
  status.adaptive={source:'bitrate',qp:null,qpMean:null,qpEstimate:qp,bitsPerPixel:p80,level,scales:BxRestoration.compressionScales(level)};
 }
 const MAX_BITRATE=15360000;
 // Rebuilds status.warnings from native prefs, telemetry and budget cuts; also reads panelHz and gpuBusy.
 function updateWarnings(){
  const w=[],pref=api.nativePref,net=status.net,dec=v=>v.toFixed(1).replace('.',globalThis.BxI18n?.decimal??',');
  if(pref('video.player.type')!==undefined&&pref('video.player.type')!=='webgl2')w.push({level:'error',key:'renderer',text:t('Renderizador não é WebGL2: o tratamento está desligado.')});
  const bitrate=pref('stream.video.maxBitrate');if(bitrate>0&&bitrate<MAX_BITRATE)w.push({level:'warn',key:'bitrate',text:t('Bitrate máximo limitado a {0} Mb/s no Better xCloud: use Ilimitado.',dec(bitrate/1024000))});
  const resolution=pref('stream.video.resolution');if(resolution&&!/^1080p/.test(resolution)&&resolution!=='auto')w.push({level:'warn',key:'resolution',text:t('Resolução alvo abaixo de 1080p.')});
  if(net?.height&&net.height<1000)w.push({level:'warn',key:'stream',text:t('O servidor está enviando {0}p.',net.height)});
  if(net?.decoder==='software')w.push({level:'warn',key:'decoder',text:t('Decodificação por software (CPU).')});
  // The panel at 90 Hz or more with a ~60 FPS stream: measured on the Poco F7 as the largest local pacing problem
  // (docs/medicoes/poco-nfs-2026-11-09: decoding 9 -> 25 ms, frame time deviation 2.5 -> 7 ms at 120 Hz).
  const hz=Number(androidCall('getDisplayHz')),asked=Number(androidCall('getRefreshRate'));status.panelHz=hz>0?Math.round(hz):null;
  const busy=androidCall('getGpuBusy');status.gpuBusy=typeof busy==='number'&&busy>=0?Math.min(100,Math.round(busy)):null;
  if(status.panelHz>=90&&net?.fpsReceived>45)w.push({level:'warn',key:'panel-hz',text:asked>0&&asked<90
   ?t('O sistema manteve a tela a {0} Hz apesar do pedido de {1} Hz: mude a taxa nas configurações do Android.',status.panelHz,asked)
   :t('Tela a {0} Hz com jogo a 60 FPS: o ritmo fica irregular. Use 60 Hz em Taxa da tela.',status.panelHz)});
  if(net?.lossPct>1)w.push({level:net.lossPct>2?'error':'warn',key:'loss',text:t('Perda de pacotes de {0}%.',dec(net.lossPct))});
  // Explicit 2K/4K above the display (e.g. 1080p HDMI to a 4K TV) is scaled back down by the browser.
  if(settings.mode==='filtered'&&['1440','2160'].includes(settings.output)&&status.display&&Number(settings.output)>status.display*1.1)w.push({level:'info',key:'output',text:t('Tela em {0}p: saída maior só aumenta custo. Use Auto.',status.display)});
  if(status.gpuTrend&&settings.mode==='filtered'&&status.measurement==='cadence'&&status.mode==='filtered')w.push({level:'info',key:'gpu-trend',text:t('GPU perto do limite (estimativa): se o ritmo cair, reduza a Resolução de saída.')});
  if(status.neural==='no-float'&&status.mode!=='waiting')w.push({level:'warn',key:'neural-float',text:t('Reconstrução neural pedida, mas não está rodando: esta GPU não renderiza em ponto flutuante (EXT_color_buffer_float).')});
  // Audit C02: a cut stays visible even when a later reduction replaced status.adaptation.
  const cut=status.effective?.cuts;
  if(cut&&settings.mode==='filtered'&&status.mode!=='waiting'){
   if(cut.antialias)w.push({level:'warn',key:'aa-cut',text:t('Antialiasing pedido, mas desligado pela redução automática de GPU.')});
   if(cut.temporal)w.push({level:'warn',key:'temporal-cut',text:t('Estabilidade em movimento pedida, mas desligada pela redução automática de GPU.')});}
  if(status.neural==='cut'&&status.mode!=='waiting')w.push({level:'warn',key:'neural-cut',text:t('Reconstrução neural pedida, mas não está rodando: desligada pela redução automática de GPU.')});
  if(status.mode==='error'&&status.error)w.push({level:'error',key:'engine',text:status.error});
  // The site reports a capped decoding time to the server; status.net.decodeMs stays the real one.
  const ps=typeof BxPlayStream==='undefined'?null:BxPlayStream.info();status.stream=ps;
  if(ps?.capActive){const real=net?.decodeMs??ps.realDecodeMs;w.push({level:'info',key:'prevent-drops',text:Number.isFinite(real)?t('Impedir queda de resolução ativo: o site informa ao servidor {0} ms de decodificação (real: {1} ms).',ps.capMs,dec(real)):t('Impedir queda de resolução ativo: o site informa ao servidor {0} ms de decodificação.',ps.capMs)});}
  status.warnings=w;
 }
 function tick(){if(activePlayer?.bxTiming)summarize(activePlayer,performance.now());smoothingTick();pollTelemetry();}
 // Starts the 1 s timer (summaries, smoothing, telemetry) if not running, and runs one tick now.
 function startSmoothing(){if(smoothingTimer===null)smoothingTimer=window.setInterval(tick,1000);tick();}
 window.addEventListener('pagehide',()=>{window.clearInterval(smoothingTimer);smoothingTimer=null;releaseSmoothing();});
 window.addEventListener('pageshow',startSmoothing);
 startSmoothing();
 // Frame timing per player: capture time on the server (RTP), arrival (WebRTC receive time) and
 // display time, plus the optional pacer ("Fluidez") that shows processed frames on a steady clock.
 const trim=(list,now)=>{while(list.length>1&&now-list[0][0]>2000)list.shift();};
 // Appends [now, value] to a timing list and drops entries older than 2 s.
 const keep=(list,value,now)=>{list.push([now,value]);trim(list,now);};
 // While the page is hidden nothing is shown (no rAF/rVFC): an interval spanning that time measures the
 // app switch, not the stream, and stays out of the graph and the measurement.
 let hiddenAt=-Infinity;
 document.addEventListener?.('visibilitychange',()=>{if(document.hidden)hiddenAt=performance.now();});
 // Records a frame shown on screen: 2 s window for the panel's pacing line, longer ring for the HUD graph.
 // A frame shown while the page is hidden (a callback already queued when it hid) starts no interval: the
 // next one would span the hidden time.
 // segment: the measurement segment of the frame shown (audit C09), not the one of the last render.
 function shownAt(t,now,engine,segment=null){if(document.hidden){t.lastShown=null;return;}if(t.lastShown==null||t.lastShown<=hiddenAt)t.display.length=0;keep(t.display,now,now);if(t.lastShown!=null&&t.lastShown>hiddenAt){status.intervals.push(now-t.lastShown);status.intervalsTotal++;if(status.intervals.length>240)status.intervals.shift();engine?.diagnostics.interval('display',now-t.lastShown,segment);}t.lastShown=now;}
 // Frame interval statistics of the values of a [time, value] list.
 const statsOf=list=>BxRestoration.frameStats(list.map(e=>e[1]));
 // Creates player.bxTiming and the rVFC callback that records presented, server and arrival times.
 function startTiming(player){
  if(player.bxTiming)return;
  const t=player.bxTiming={server:[],arrival:[],display:[],presentedLog:[],clock:BxRestoration.createRtpClock(),pendingRtp:null,metaId:null,raf:null,pacer:null,shown:null,vfAt:null,vfExpected:null,vfPresentation:null,vfReceive:null};
  const video=player.$video;if(!video?.requestVideoFrameCallback)return;
  // Registered before Better xCloud's own draw callback, so a frame's metadata usually comes first;
  // attach() covers the opposite order.
  const onMeta=(now,meta)=>{
   if(player.isStopped)return;t.metaId=video.requestVideoFrameCallback(onMeta);
   // Direct capture records server/arrival times from its own frames (every decoded one).
   if(player.bxDirect?.frames>0)return;
   const at=performance.now(),presented=meta?.presentedFrames;
   // Measurement only: the frame's expected display time and its receive/presentation times, read by updateFrame
   // (the draw callback of the same frame) for the late and pipeline series. Field writes, no allocation.
   if(player.bxDiagnostics?.active){t.vfAt=at;t.vfExpected=meta?.expectedDisplayTime;t.vfPresentation=meta?.presentationTime;t.vfReceive=meta?.receiveTime;}
   // Frames the browser presented between two callbacks never reached the treatment (nor the canvas).
   const step=presented-t.presented;t.presented=presented;
   if(Number.isFinite(step)&&step>0){keep(t.presentedLog,step,at);player.bxRender?.diagnostics.skipped(step-1);}
   const rtp=meta&&Number.isFinite(meta.rtpTimestamp)?t.clock(meta.rtpTimestamp):null,arrival=Number.isFinite(meta?.receiveTime)?meta.receiveTime:at;
   origin(player,t,rtp,arrival,at,step);
   if(rtp!==null&&!(t.pacer&&t.pacer.attach(rtp)))t.pendingRtp=rtp;
  };
  t.metaId=video.requestVideoFrameCallback(onMeta);
 }
 // Server and arrival intervals for the measurement, from the frames reaching the treatment.
 function origin(player,t,server,arrival,at,step){
  const diag=player.bxRender?.diagnostics;
  keep(t.arrival,arrival,at);
  if(t.originAt!=null&&t.originAt>hiddenAt&&!document.hidden&&at-t.originAt<=2000){
   const delta=step===1&&t.lastServer!=null&&server!=null?server-t.lastServer:null;
   const valid=Number.isFinite(delta)&&delta>0;
   t.server.push([at,valid?delta:null,Number.isFinite(step)&&step>0?step:1]);trim(t.server,at);
   if(diag?.active){if(valid)diag.interval('server',delta);diag.interval('arrival',arrival-t.lastArrival);}
  }
  t.lastServer=server;t.lastArrival=arrival;t.originAt=document.hidden?null:at;
 }
 // Switching between video and direct capture changes the clocks: start the origin windows over.
 function clearOrigin(player){const t=player.bxTiming;if(!t)return;t.server.length=0;t.arrival.length=0;t.presentedLog.length=0;t.originAt=t.lastServer=t.lastArrival=null;t.presented=undefined;}
 // Stops the pacer loop, counts its unshown frames as dropped and releases (or keeps) the paced slots.
 function stopPacer(player,keepTargets=false){
  const t=player.bxTiming;if(!t?.pacer)return;
  if(t.raf!==null)cancelAnimationFrame(t.raf);
  const dropped=t.pacer.queued+t.pacer.dropped-t.pacerDropped;
  if(dropped>0)player.bxRender?.diagnostics.dropped(dropped);
  t.raf=null;t.pacer=null;t.shown=null;player.bxRender?.releasePaced(keepTargets);
 }
 // Stops the pacer and the rVFC callback and removes player.bxTiming.
 function stopTiming(player){const t=player.bxTiming;if(!t)return;stopPacer(player);if(t.metaId!==null)player.$video?.cancelVideoFrameCallback?.(t.metaId);player.bxTiming=null;}
 // Pacer for this Fluidez mode (auto resolves to its current mode); a new one restarts the rAF loop.
 function ensurePacer(player,mode){
  const t=player.bxTiming;if(mode==='auto')mode=(t.auto??=BxRestoration.createAutoFluidity()).mode;if(t.pacer?.mode===mode)return t.pacer;
  stopPacer(player,true);t.pacer=BxRestoration.createPacer(mode);t.pacerDropped=0;player.bxDiagnostics?.event('fluidity',{mode});
  // rAF loop: presents the slot the pacer releases now and records the wait and treated intervals.
  const tick=()=>{
   if(!t.pacer||player.isStopped){t.raf=null;return;}
   t.raf=requestAnimationFrame(tick);
   const now=performance.now(),f=t.pacer.tick(now),engine=player.bxRender;t.lastTick=now;
   const dropped=t.pacer.dropped;if(dropped>t.pacerDropped){engine?.diagnostics.dropped(dropped-t.pacerDropped);t.pacerDropped=dropped;}
   if(f&&engine&&renderable(player)&&engine.present(f.slot)){t.shown=f.slot;const end=performance.now(),segment=engine.lastPresented?.segment??null;shownAt(t,end,engine,segment);
    if(f.arrival>hiddenAt)engine.diagnostics.interval('wait',now-f.arrival,segment);
    // Receive time of the frame to the submission of its treated image (audit C10), in the frame's own segment.
    if(Number.isFinite(f.receive)&&f.receive>hiddenAt)engine.diagnostics.interval('treated',end-f.receive,segment);
    if(player.gl&&!player.gl.isContextLost())player.gl.useProgram(player.program);}
  };
  t.raf=requestAnimationFrame(tick);return t.pacer;
 }
 // Five persistent output textures: the one on screen, up to three queued, one being written.
 function freeSlot(t){const used=new Set([t.shown,...t.pacer.pending.map(f=>f.slot)]);for(let i=0;i<5;i++){const name='paced'+i;if(!used.has(name))return name;}return t.pacer.pending[0]?.slot||'paced0';}
 // Renderer (Spec 4). The WebGL2 engine always exists. The WebGPU one draws on its own canvas, placed under
 // the WebGL2 canvas, which then turns transparent (opacity 0) and keeps receiving input. Both are positioned
 // alike: on www.xbox.com by Better xCloud's '#game-stream canvas' CSS, on play.xbox.com by the classes the host
 // puts on the WebGL2 canvas (bxif-play-canvas), which syncCanvas copies. A WebGPU failure (creation, validation
 // error, device lost) or a frame only WebGL2 draws (neural restoration, temporal) shows WebGL2 again from the
 // next frame on, without a reload; after a failure WebGPU is retried only when the setting changes.
 // 'auto' compares the adapter {vendor, architecture} with BxRestoration.AUTO_WEBGPU: the probe is filled by the
 // WebGPU engine when one is created and, only while that list names a GPU, by one requestAdapter (no device).
 const adapterKey=a=>({vendor:a?.vendor??null,architecture:a?.architecture??null});
 let probing=false;
 // Probes the WebGPU adapter once for the auto renderer, only while AUTO_WEBGPU names a GPU.
 function probeAdapter(){if(probing||status.renderer.probe||!BxRestoration.AUTO_WEBGPU.length||!globalThis.BxWebGPU?.supported())return;probing=true;
  BxWebGPU.probe({powerPreference:powerPreference()}).then(info=>{status.renderer.probe=adapterKey(info);},()=>{status.renderer.probe=adapterKey(null);});}
 // Better xCloud's video.player.powerPreference as a WebGPU powerPreference (high-performance by default).
 function powerPreference(){let power;try{power=typeof getStreamPref==='function'?getStreamPref('video.player.powerPreference'):undefined;}catch{}return power==='low-power'?'low-power':'high-performance';}
 // Whether the renderer setting asks for WebGPU (auto: BxRestoration.autoRenderer of the probed adapter).
 function wantsWebGPU(){return settings.renderer==='webgpu'||settings.renderer==='auto'&&BxRestoration.autoRenderer(status.renderer.probe)==='webgpu';}
 // Better xCloud still draws or reads the WebGL2 canvas when WebGPU is off: only the GL context matters then.
 function renderable(player){return player.bxRender!==player.bxEngine||!!player.gl&&!player.gl.isContextLost();}
 // Switches the player to engine (canvas visibility, active engine) and restarts the cadence comparison.
 function setRenderer(player,engine){
  if(player.bxRender===engine)return;
  // The history of the engine taking over predates the frames the other one drew (audit 10.2.4).
  stopPacer(player);engine.resetHistory?.();player.bxRender=engine;if(activePlayer===player)activeEngine=engine;
  const gpu=engine!==player.bxEngine,g=player.bxGpu;player.bxDiagnostics?.event('renderer',{to:gpu?'webgpu':'webgl2'});
  if(g)g.canvas.style.visibility=gpu?'visible':'hidden';
  player.$canvas.style.opacity=gpu?'0':'';
  // A new renderer starts its own budget and cadence comparison.
  player.bxLastFrame=null;player.bxTimes=[];player.bxReferenceFps=null;player.bxCadenceMark=performance.now();
  status.renderer.active=gpu?'webgpu':'webgl2';
 }
 // The WebGPU canvas follows the WebGL2 one: inline style, classes (play.xbox.com positions by class) and size.
 function syncCanvas(player,g){const c=player.$canvas,css=c.style.cssText,classes=c.className;
  if(g.css!==css){g.css=css;g.canvas.style.cssText=css;g.canvas.style.opacity='';g.canvas.style.pointerEvents='none';g.canvas.style.visibility=player.bxRender===g.engine?'visible':'hidden';}
  if(g.classes!==classes){g.classes=classes;g.canvas.className=classes;}
  if(g.canvas.width!==c.width)g.canvas.width=c.width;if(g.canvas.height!==c.height)g.canvas.height=c.height;}
 // Destroys the player's WebGPU engine and canvas and returns drawing to WebGL2.
 function stopGpu(player){const g=player.bxGpu;if(!g)return;
  if(player.bxRender===g.engine&&g.engine)setRenderer(player,player.bxEngine);
  player.bxGpu=null;try{g.engine?.destroy();}catch{}g.canvas.remove();
  if(status.renderer.state!=='fallback'){status.renderer.state='webgl2';status.renderer.reason='';}}
 // Marks WebGPU failed for this player (retried after a renderer change) and falls back to WebGL2.
 function gpuFailed(player,reason){player.bxGpuFailed=true;console.warn('[Bx Restoration] WebGPU → WebGL2:',reason);player.bxDiagnostics?.event('renderer-failed',{reason});stopGpu(player);
  Object.assign(status.renderer,{state:'fallback',active:'webgl2',reason:t('WebGPU falhou, usando WebGL2: {0}',reason)});}
 // Creates the WebGPU canvas under the WebGL2 one and the engine asynchronously (state starting until ready).
 function startGpu(player){
  const g=player.bxGpu={state:'starting',canvas:document.createElement('canvas'),engine:null,css:null,classes:null};
  Object.assign(status.renderer,{state:'starting',reason:t('Preparando o WebGPU (compilação dos shaders)')});
  g.canvas.dataset.bxRenderer='webgpu';g.canvas.setAttribute('aria-hidden','true');player.$canvas.insertAdjacentElement('beforebegin',g.canvas);syncCanvas(player,g);
  BxWebGPU.create(g.canvas,{powerPreference:powerPreference(),diagnostics:player.bxDiagnostics,settings:nativeSettings({...settings})}).then(engine=>{
   if(player.bxGpu!==g||player.isStopped){engine.destroy();return;}
   g.engine=engine;g.state='ready';engine.onfail=reason=>{if(player.bxGpu===g)gpuFailed(player,reason);};
   Object.assign(status.renderer,{state:'webgpu',reason:'',adapter:engine.adapter,timestamps:engine.timestamps,warmMs:Math.round(engine.warmMs),probe:adapterKey(engine.adapter)});
  },error=>{if(player.bxGpu===g)gpuFailed(player,String(error?.message||error));});
 }
 // Before each frame: the renderer the setting asks for, once ready, and WebGL2 otherwise.
 function chooseRenderer(player,renderSettings,w,h){
  status.renderer.setting=settings.renderer;
  if(player.bxRendererEpoch!==rendererEpoch){player.bxRendererEpoch=rendererEpoch;player.bxGpuFailed=false;if(status.renderer.state==='fallback')Object.assign(status.renderer,{state:'webgl2',reason:''});}
  if(settings.renderer==='auto')probeAdapter();
  if(!wantsWebGPU()){stopGpu(player);setRenderer(player,player.bxEngine);return;}
  if(!player.bxGpu&&!player.bxGpuFailed){if(globalThis.BxWebGPU?.supported())startGpu(player);else{player.bxGpuFailed=true;Object.assign(status.renderer,{state:'fallback',reason:t('WebGPU indisponível neste navegador: usando WebGL2')});}}
  const g=player.bxGpu,ready=g?.state==='ready'&&!g.engine.failed,ok=ready&&g.engine.supports(renderSettings,w,h,w,h);
  setRenderer(player,ok?g.engine:player.bxEngine);
  // Not drawable yet: neural restoration (WebGL2 only), or the temporal pipelines still compiling.
  if(ready)status.renderer.reason=ok?'':renderSettings.mode==='filtered'&&renderSettings.neural>0?t('Reconstrução neural só roda no WebGL2: usando WebGL2'):t('Preparando o WebGPU (compilação dos shaders)');
 }
 const proto=WebGL2Player.prototype,setup=proto.setupShaders,frame=proto.updateFrame,destroy=proto.destroy;
 // Restores Better xCloud's GL state and draws the frame with its original updateFrame (untreated).
 function fallback(player){const gl=player.gl;if(gl&&!gl.isContextLost()){gl.bindVertexArray(null);gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,player.bxOriginalTexture);gl.useProgram(player.program);gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(0,0,player.$canvas.width,player.$canvas.height);player.updateCanvas();frame.call(player);}}
 proto.setupShaders=async function(){
  await setup.call(this);if(this.isStopped||!this.gl)return;
  // Context attributes are fixed when the canvas gets its context (one canvas per player): the panel
  // compares this with the setting to say when a change waits for the next session.
  try{status.desynchronized=!!this.gl.getContextAttributes()?.desynchronized;}catch{status.desynchronized=null;}
  stopGpu(this);this.bxEngine?.destroy();this.bxRender=null;this.bxOriginalTexture=this.gl.getParameter(this.gl.TEXTURE_BINDING_2D);
  // One measurement per player, shared by the WebGL2 and WebGPU engines (and kept across a context restore).
  // The saved settings go to the constructor, so their spatial variant is compiled now, not inside the first frames (audit F8).
  try{this.bxDiagnostics??=BxRestoration.createDiagnostics();this.bxEngine=new BxRestoration.Engine(this.gl,BxShaders,{diagnostics:this.bxDiagnostics,settings:nativeSettings({...settings})});this.bxRender=this.bxEngine;activeEngine=this.bxEngine;activePlayer=this;status.mode='ready';status.error='';}
  catch(error){status.mode='error';status.error=String(error.message||error);console.warn('[Bx Restoration]',error);}
  finally{this.gl.bindVertexArray(null);this.gl.activeTexture(this.gl.TEXTURE0);this.gl.bindTexture(this.gl.TEXTURE_2D,this.bxOriginalTexture);this.gl.useProgram(this.program);}
  this.bxLastFrame=null;this.bxLastSettings='';this.bxTimes=[];startTiming(this);
  if(!this.bxListeners){
   // Drops temporal history and the cadence reference (seek, pause, emptied).
   const reset=()=>{this.bxEngine?.resetHistory();this.bxGpu?.engine?.resetHistory();this.bxLastFrame=null;this.bxReferenceFps=null;this.bxTimes=[];this.bxCadenceMark=performance.now();};
   // WebGL context lost: keeps it restorable and reports the error until it is restored.
   const lost=e=>{e.preventDefault();reset();status.mode='error';status.error=t('Contexto GPU perdido; aguardando restauração');};
   // WebGL context restored: rebuilds both engines through setupShaders.
   const restored=()=>{stopPacer(this);stopGpu(this);this.bxEngine?.destroy();this.bxEngine=this.bxRender=null;this.setupShaders().catch(e=>{status.error=String(e.message);});};
   this.bxListeners={reset,lost,restored};
   for(const name of ['seeking','pause','emptied'])this.$video.addEventListener(name,reset);
   this.$canvas.addEventListener('webglcontextlost',lost);this.$canvas.addEventListener('webglcontextrestored',restored);
  }
 };
 // Settings for one frame: native processing mode, compression-adaptive strengths and the output
 // resolved from the on-screen size. Also sizes the canvas (which restarts the pacer).
 // Sharpness comes from this panel, shared by the treatment and the CAS-only reference; the native processing
 // and its mode come from the Better xCloud menu when there is one.
 function nativeSettings(s){
  if(typeof getStreamPref==='function'){
   const processing=getStreamPref('video.processing'),mode=getStreamPref('video.processing.mode');
   if(['cas','usm'].includes(processing))s.processing=processing;
   if(['quality','performance'].includes(mode))s.processingMode=mode;
  }
  return s;
 }
 // Settings, output size and renderer for one frame; resizes the canvas and restarts cadence on new conditions.
 function frameSettings(player,w,h){
  const renderSettings=nativeSettings({...settings});
  // Compression-adaptive strengths (QP level from the telemetry; neutral until it is known).
  if(settings.adaptive&&settings.mode==='filtered'&&status.adaptive){const k=status.adaptive.scales;
   renderSettings.cleanup=Math.min(1,settings.cleanup*k.cleanup);renderSettings.deband=Math.min(1,settings.deband*k.deband);renderSettings.detail=Math.min(1,settings.detail*k.detail);}
  const shown=shownHeight(player,w,h);renderSettings.output=BxRestoration.resolveOutput(settings.output,shown,h);
  chooseRenderer(player,renderSettings,w,h);
  const size=player.bxRender.outputSize(w,h,renderSettings),ow=size.width,oh=size.height;
  if(player.bxMode!==settings.mode){player.bxTimes=[];player.bxCadenceMark=performance.now();player.bxMode=settings.mode;}
  // Keep the reference cadence when the budget reduces output automatically.
  // Only user-selected output/source/FPS changes invalidate the comparison.
  // The frame source too: direct capture counts every decoded frame, the video path only those it presents.
  const conditions=`${w}:${h}:${settings.output}:${player.targetFps}:${player.bxDirect?'direct':'video'}`;
  if(player.bxConditions!==conditions){player.bxReferenceFps=null;player.bxTimes=[];player.bxCadenceMark=performance.now();player.bxConditions=conditions;}
  if(player.$canvas.width!==ow||player.$canvas.height!==oh){player.bxDiagnostics?.event('resize',{from:[player.$canvas.width,player.$canvas.height],to:[ow,oh]});player.$canvas.width=ow;player.$canvas.height=oh;player.bxRender.resetHistory();stopPacer(player);}
  if(player.bxGpu)syncCanvas(player,player.bxGpu);
  return {renderSettings,shown,ow,oh};
 }
 // Summaries share a 2 s window. Expire old samples even when the pacer stops submitting frames.
 function summarize(player,now){
  const timing=player.bxTiming;
  const last=timing.summaryAt??-Infinity;
  if(now-last<250)return;
  timing.summaryAt=now;
  const times=player.bxTimes,cutoff=Math.max(now-2000,hiddenAt);
  while(times.length&&times[0]<cutoff)times.shift();
  for(const list of [timing.display,timing.arrival,timing.presentedLog])while(list.length&&list[0][0]<cutoff)list.shift();
  const submitted=timing.display;
  // Frames per second from count timestamps since start; null with under 2 frames.
  const rate=(count,start)=>count>1&&now>start?(count-1)*1000/(now-start):null;
  status.fps=status.fpsTreated=rate(times.length,times[0]);
  status.fpsShown=rate(submitted.length,submitted[0]?.[0])??(status.fpsTreated!==null?0:null);
  status.pacing=statsOf(submitted);
  const direct=!!player.bxDirect;
  status.origin={server:BxRestoration.serverCadenceStats(timing.server,now),arrival:statsOf(timing.arrival),arrivalNetwork:direct?!!timing.arrivalNetwork:true,presented:direct?null:timing.presentedLog.reduce((a,e)=>a+e[1],0),missed:direct?null:timing.presentedLog.reduce((a,e)=>a+e[1]-1,0)};
  // Auto dwell counts observed stream time only: no server sample in the last 250 ms (idle, stall) or a page
  // hidden since the previous summary restarts it.
  const observed=now-timing.server.at(-1)?.[0]<=250&&hiddenAt<last?status.origin.server:null;
  if(settings.fluidity==='auto')(timing.auto??=BxRestoration.createAutoFluidity()).update(observed?.deviationMs,observed?.meanMs,now);
 }
 // Status after a rendered frame; newFrame feeds the FPS and the cadence-based GPU adaptation.
 function publish(player,{w,h,ow,oh,shown,newFrame,timing}){
  const direct=!!player.bxDirect;
  const engine=player.bxRender;
  status.mode=api.diagnostic?'diagnostic':settings.mode;status.frames=engine.frames;status.lastFrame=Date.now();status.resolution=`${w}×${h} → ${ow}×${oh}`;
  status.gpuP95=engine.budget.p95;status.measurement=engine.ext?'gpu':'cadence';status.adaptation=engine.budget.reason;
  status.effective=engine.effective??null;status.cuts=engine.budget.cuts;
  status.gpuEstimate=engine.ext?null:engine.gpuEstimate;
  // Whether the neural restoration asked for is drawn: the engine drawing decides (WebGPU draws with
  // neural > 0 only after its budget cut it); without float targets it never runs (audit N5, item 4).
  status.neural=settings.mode!=='filtered'||!(settings.neural>0)?'off':!engine.floatTargets?'no-float':!engine.budget.neuralAllowed?'cut':'running';
  status.display=shown;
  const now=performance.now();if(newFrame)player.bxTimes.push(now);
  summarize(player,now);
  status.fluidity=timing.pacer?{mode:timing.pacer.mode,auto:settings.fluidity==='auto',extraMs:timing.pacer.extraDelayMs,dropped:timing.pacer.dropped}:null;
  if(direct)status.capture={active:true,frames:player.bxDirect.rendered,reason:''};
  if(newFrame&&now-(player.bxCadenceMark||0)>2000){
   if(settings.mode!=='filtered')player.bxReferenceFps=status.fps;
   else if(!engine.ext){
    // Frames shown against frames decoded now. The <video> element also skips frames that arrive together
    // with no GPU overload, more at 60 FPS: the margin depends on the path and the rate (cadenceMargin).
    // A page that was just hidden leaves a gap in the window. Without a live figure, the reference
    // measured in CAS/original (same path) stays.
    const budget=engine.budget,live=BxRestoration.liveCadence(status.net?.fpsReceived,player.targetFps),list=timing.display,span=list.length>1?list.at(-1)[0]-list[0][0]:0;
    if(live===null)budget.cadence(player.bxReferenceFps,status.fps);
    else if(span>0&&now-hiddenAt>4000)budget.cadence(live,(list.length-1)*1000/span,BxRestoration.cadenceMargin(direct,live));
    // Early warning from the fence trend: shown, never acted on.
    status.gpuTrend=budget.fenceTrend(engine.gpuEstimate?.p50,live??player.bxReferenceFps??status.fps);
   }
   player.bxCadenceMark=now;
  }
 }
 // True when the engine still has MAX_IN_FLIGHT frames on the GPU: the frame is counted and left untreated, so
 // the GPU queue (and the latency) cannot grow; the shown cadence falls and the budget adapts (audit 10.2.4 E1).
 function gpuBusy(player,engine){if(!engine?.busy?.())return false;status.busySkipped++;player.bxDiagnostics?.busy(1);return true;}
 // Treatment error: WebGPU falls back to WebGL2; a WebGL2 error stops the treatment, frames shown untreated.
 function fail(player,error){
  // A WebGPU failure only hands the frames back to WebGL2.
  if(player.bxRender&&player.bxRender!==player.bxEngine){gpuFailed(player,String(error?.message||error));return;}
  status.mode='error';status.error=String(error.message||error);stopDirect(player,t('Erro no tratamento'));stopPacer(player);stopGpu(player);player.bxEngine.destroy();player.bxEngine=player.bxRender=null;activeEngine=null;fallback(player);}
 // Direct capture (Fluidez only): the <video> element shows at most one frame per display refresh, so
 // frames arriving together are skipped before the treatment sees them. Reading the WebRTC track with
 // MediaStreamTrackProcessor delivers every decoded frame; each VideoFrame is processed into a paced
 // texture and closed at once, so the hardware decoder never waits for the pacer.
 function startDirect(player){
  const source=player.$video?.srcObject?.getVideoTracks?.()[0];
  if(!source||source.readyState!=='live'||!api.directSupported())return false;
  let track=null,reader;
  try{track=source.clone();reader=new MediaStreamTrackProcessor({track}).readable.getReader();}
  catch(error){track?.stop();status.capture={active:false,frames:0,reason:t('Indisponível: {0}',error.message||error)};return false;}
  const d=player.bxDirect={track,reader,frames:0,rendered:0,started:performance.now(),lastAt:null,videoMark:null,nextAt:null};
  status.capture={active:true,frames:0,reason:''};player.bxDiagnostics?.event('capture',{active:true});
  (async()=>{let reason=t('Fluxo de vídeo encerrado'),ended=true;
   try{for(;;){const {value,done}=await reader.read();if(done)break;
     try{if(player.bxDirect!==d)break;d.frames++;d.lastAt=performance.now();d.videoMark=null;renderDirect(player,value);}finally{value.close();}}}
   catch(error){reason=String(error?.message||error);ended=false;}
   finally{if(player.bxDirect===d)stopDirect(player,reason,ended);}})();
  return true;
 }
 // ended: the track finished normally (the panel styles it apart without reading the translated reason).
 function stopDirect(player,reason,ended=false){
  const d=player.bxDirect;if(!d)return;player.bxDirect=null;
  try{d.reader.cancel().catch(()=>{});}catch{}d.track.stop();
  status.capture={active:false,frames:d.rendered,reason,ended};clearOrigin(player);player.bxDiagnostics?.event('capture',{active:false,reason});
  // The video path has another time base and clock: no temporal history across the switch (audit C13).
  player.bxEngine?.resetHistory();player.bxGpu?.engine?.resetHistory();
 }
 // Treats one direct-capture VideoFrame into a paced slot, after origin timing and the FPS limit.
 function renderDirect(player,frame){
  const d=player.bxDirect,tm=player.bxTiming;
  if(!d||!player.bxEngine||player.isStopped||!player.gl||player.gl.isContextLost())return;
  const w=frame.displayWidth,h=frame.displayHeight;if(!w||!h)return;
  // Every decoded frame: capture time (VideoFrame timestamp) and arrival, before the FPS limit.
  // Arrival: the network receive time when the browser gives VideoFrame metadata, otherwise the delivery
  // to this script, which adds decoding and main-thread delays (status.origin.arrivalNetwork false).
  const at=performance.now(),ms=frame.timestamp/1000;let meta=null;try{meta=frame.metadata?.();}catch{}
  const network=Number.isFinite(meta?.receiveTime),arrival=network?meta.receiveTime:at;
  if(tm){if(d.frames===1)clearOrigin(player);tm.arrivalNetwork=network;origin(player,tm,ms,arrival,at,1);}
  // Nothing is shown while the page is hidden (no rAF): close frames without processing them.
  if(document.hidden||tm?.pacer&&tm.lastTick!=null&&performance.now()-tm.lastTick>250)return;
  // Better xCloud's FPS limit, on capture time (frames may arrive bunched); same rule as shouldDraw.
  const fps=player.targetFps;
  if(fps<=0)return;
  if(fps<60){const interval=1000/fps;
   if(d.nextAt==null||ms-d.nextAt>interval)d.nextAt=ms+interval;else if(ms<d.nextAt-2)return;else d.nextAt+=interval;}
  if(gpuBusy(player,player.bxRender))return;
  try{
   const {renderSettings,shown,ow,oh}=frameSettings(player,w,h),timing=player.bxTiming||(startTiming(player),player.bxTiming);
   // VideoFrame timestamps follow the capture cadence on a monotonic clock (in Chromium, time since
   // boot): the pacer's 'frame' clock and the temporal time base.
   // WebGPU imports the VideoFrame without a copy (importExternalTexture) and reports its own failures.
   const engine=player.bxRender,gl=engine===player.bxEngine,pacer=ensurePacer(player,settings.fluidity),slot=freeSlot(timing),check=gl&&d.rendered<3;
   if(check)player.gl.getError();
   if(!engine.render(frame,ow,oh,renderSettings,ms/1000,api.diagnostic,slot,true))return;
   // Some drivers may not take a decoder frame as a texture: check the first frames once and fall back.
   if(check&&player.gl.getError()!==player.gl.NO_ERROR){stopDirect(player,t('A GPU não aceitou o quadro direto: usando o vídeo'));player.bxDirectFailed=true;return;}
   d.rendered++;pacer.add({slot,arrival:performance.now(),rtp:ms,clock:'frame',receive:network&&player.bxDiagnostics?.active?arrival:null});
   publish(player,{w,h,ow,oh,shown,newFrame:true,timing});
   // Main-thread cost of this frame (measurement only; the late series needs the rVFC metadata, video path only).
   if(player.bxDiagnostics?.active)player.bxDiagnostics.interval('cpu',performance.now()-at);
  }catch(error){fail(player,error);}
  finally{if(player.gl&&!player.gl.isContextLost())player.gl.useProgram(player.program);}
 }
 // Starts, keeps or stops direct capture for the current settings; true while it renders the frames.
 function directCapture(player){
  const want=settings.fluidity!=='off'&&settings.capture==='direct';
  if(player.bxCaptureEpoch!==captureEpoch){player.bxCaptureEpoch=captureEpoch;player.bxDirectFailed=false;}
  if(!want){if(player.bxDirect)stopDirect(player,'');return false;}
  if(!player.bxDirect&&!player.bxDirectFailed&&!startDirect(player)){player.bxDirectFailed=true;if(!status.capture.reason)status.capture={active:false,frames:0,reason:t('Captura direta indisponível neste navegador')};}
  const d=player.bxDirect;if(!d)return false;
  // The video path keeps rendering until the first direct frame; with none within 2 s, it stays.
  if(d.frames===0&&performance.now()-d.started>2000){stopDirect(player,t('Nenhum quadro da captura direta: usando o vídeo'));player.bxDirectFailed=true;return false;}
  // Watchdog (audit C13): after the first frames the reader may stop delivering while the track still reads live.
  // This runs from the video's own frame callback, so the <video> element is presenting frames: when it shows more
  // than 5 new ones over a second without any direct frame (page visible, not paused), the video path takes over.
  // Retried, as a failure to start, after a change of capture or Fluidez.
  if(d.frames>0&&!document.hidden&&!player.$video?.paused&&performance.now()-d.lastAt>1000){
   // Without the video's frame counter, 3 s without a direct frame.
   const count=player.$video?.getVideoPlaybackQuality?.().totalVideoFrames,known=Number.isFinite(count);
   if(known&&d.videoMark===null)d.videoMark=count;
   if(known?count-d.videoMark>5:performance.now()-d.lastAt>3000){stopDirect(player,t('A captura direta parou de entregar quadros: usando o vídeo'));player.bxDirectFailed=true;return false;}
  }
  return d.frames>0;
 }
 proto.updateFrame=function(){
  if(!this.bxEngine){fallback(this);return;}
  if(this.isStopped)return;
  // Measurement only: the main-thread time of this call (cpu series) is taken from here to after publish.
  const t0=this.bxDiagnostics?.active?performance.now():0;
  if(directCapture(this))return;
  const video=this.$video,w=video.videoWidth||video.width,h=video.videoHeight||video.height;
  if(!w||!h)return;
  const time=Number.isFinite(video.currentTime)?video.currentTime:performance.now()/1000;
  const count=video.getVideoPlaybackQuality?.().totalVideoFrames;
  // WebRTC counts totalVideoFrames on arrival, so a frame that arrived before the previous
  // callback can be presented later with the same count. The presented-frame counter from
  // requestVideoFrameCallback marks every new frame on screen.
  const presented=this.bxTiming?.presented,id=Number.isFinite(presented)?presented+'/':'';
  const token=count>0?`${id}${count}:${w}:${h}`:`${id}${time}:${w}:${h}`;
  const newFrame=this.bxLastFrame!==token;
  // Checked before frameSettings: a skipped frame must not resize (and so clear) the canvas it leaves untouched.
  if(newFrame&&gpuBusy(this,this.bxRender))return;
  const {renderSettings,shown,ow,oh}=frameSettings(this,w,h);
  const engine=this.bxRender,controls=JSON.stringify(renderSettings)+api.diagnostic+':'+engine.budget.revision+':'+engine.renderer;
  if(this.bxLastFrame===token&&this.bxLastSettings===controls){engine.poll();return;}
  try{
   const timing=this.bxTiming||(startTiming(this),this.bxTiming);
   if(settings.fluidity!=='off'){
    // Process now, show on the pacer's clock. A settings change on the same frame redraws it at once.
    // The last pass (sharpening or SGSR) runs at present(), straight to the canvas (Spec 3 item 8).
    const pacer=ensurePacer(this,settings.fluidity),slot=newFrame||!timing.shown?freeSlot(timing):timing.shown;
    if(!engine.render(video,ow,oh,renderSettings,time,api.diagnostic,slot,true))return;
    timing.lastSlot=slot;
    if(newFrame||!timing.shown){const rtp=timing.pendingRtp;timing.pendingRtp=null;
     const receive=t0&&timing.vfAt!=null&&performance.now()-timing.vfAt<50&&Number.isFinite(timing.vfReceive)?timing.vfReceive:null;
     pacer.add({slot,arrival:performance.now(),rtp,receive});}
    else if(engine.present(slot))this.gl.useProgram(this.program);
   }else{
    if(timing.pacer){stopPacer(this);this.bxDiagnostics?.event('fluidity',{mode:'off'});}
    if(!engine.render(video,ow,oh,renderSettings,time,api.diagnostic))return;
    if(newFrame){const end=performance.now();shownAt(timing,end,engine,engine.lastPresented?.segment??null);
     if(t0&&timing.vfAt!=null&&end-timing.vfAt<50&&Number.isFinite(timing.vfReceive))this.bxDiagnostics.interval('treated',end-timing.vfReceive,engine.lastPresented?.segment??null);}
   }
   this.bxLastFrame=token;this.bxLastSettings=controls;
   publish(this,{w,h,ow,oh,shown,newFrame,timing});
   if(t0){const d=this.bxDiagnostics,end=performance.now();d.interval('cpu',end-t0);
    // Lateness against the expected display time and receive-to-presentation latency of the frame whose rVFC
    // metadata arrived just before this draw (same task, under 50 ms); each metadata set is used once. The rVFC
    // runs in the rendering step of the vsync the frame was expected on, or one later, so the lateness is 0 or
    // about one vsync, more when the main thread is behind; its upper tail (p95/p99/max) is the one to read.
    if(newFrame&&timing.vfAt!=null&&end-timing.vfAt<50){if(Number.isFinite(timing.vfExpected))d.interval('late',end-timing.vfExpected);
     if(Number.isFinite(timing.vfPresentation)&&Number.isFinite(timing.vfReceive))d.interval('pipeline',timing.vfPresentation-timing.vfReceive);timing.vfAt=null;}}
  }catch(error){fail(this,error);}
  finally{if(this.gl&&!this.gl.isContextLost())this.gl.useProgram(this.program);}
 };
 proto.destroy=function(){
  stopDirect(this,'');stopTiming(this);this.bxResize?.disconnect();this.bxResize=null;
  if(activePlayer===this)activePlayer=null;if(activeEngine===this.bxEngine||activeEngine===this.bxRender)activeEngine=null;stopGpu(this);this.bxEngine?.destroy();this.bxEngine=this.bxRender=null;
  if(this.bxListeners){const {reset,lost,restored}=this.bxListeners;for(const name of ['seeking','pause','emptied'])this.$video.removeEventListener(name,reset);this.$canvas.removeEventListener('webglcontextlost',lost);this.$canvas.removeEventListener('webglcontextrestored',restored);this.bxListeners=null;}
  status.mode='waiting';status.lastFrame=0;status.neural='off';api.diagnostic=false;destroy.call(this);
 };
 api.mountControls=parent=>api.panel?.mount(parent);
})();

// "Tratamento de imagem" panel inside Better xCloud's video settings, and api.ui (helpers shared with
// the in-game HUD, hud.js). Both read and change state only through window.BxImageFilter
// (docs/api-imagefilter.md) and window.BxAndroid. Controls follow Better xCloud's navigation rules:
// every setting is an <input type=range> with integer steps (D-pad Left/Right change it, A cycles it),
// every action a <button>; nothing uses <select>, <svg> or the bx-focusable class.
(() => {
 const api = window.BxImageFilter, settings = api.settings, status = api.status, doc = document;
 const VERSION = 'v10.2.4';
 // True for a finite number (rejects null, NaN, Infinity and non-numbers).
 const num = v => typeof v === 'number' && Number.isFinite(v);
 const t = globalThis.BxI18n?.t || ((s, ...a) => s.replace(/\{(\d)\}/g, (m, i) => a[i] ?? m));

 /* =============================== api.ui =============================== */
 const styleParts = {};
 // One <style id="bxif-style"> for panel and HUD; each part is added once.
 function ensureStyle(part, css) {
  let el = doc.getElementById('bxif-style');
  if (styleParts[part] && el) return;
  styleParts[part] = css;
  if (!el) {
   el = doc.createElement('style'); el.id = 'bxif-style';
   el.textContent = Object.values(styleParts).join('\n');
   (doc.head || doc.documentElement).append(el);
  } else el.append(doc.createTextNode(css));
 }
 const fmt = (v, d = 1) => num(v) ? v.toFixed(d).replace('.', globalThis.BxI18n?.decimal ?? ',') : '—';
 // Milliseconds: one decimal below 9.95, whole number above; '—' when missing.
 const fmtMs = v => !num(v) ? '—' : Math.abs(v) < 9.95 ? fmt(v, 1) : String(Math.round(v));
 // Rounded integer as text, or '—' when missing.
 const fmtInt = v => num(v) ? String(Math.round(v)) : '—';
 // Rounded integer with the language's thousands separator, or '—' when missing.
 const fmtThousands = v => num(v) ? String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, globalThis.BxI18n?.thousands ?? '.') : '—';
 // Target cadence: 60 or 30 FPS, from the server clock, then the screen, then the received FPS.
 function target() {
  const o = status.origin, p = status.pacing, n = status.net;
  let N = 60;
  if (num(o?.server?.meanMs)) N = o.server.meanMs < 25 ? 60 : 30;
  else if (num(p?.meanMs)) N = p.meanMs < 25 ? 60 : 30;
  else if (num(n?.fpsReceived)) N = n.fpsReceived >= 45 ? 60 : 30;
  return {N, T: 1000 / N};
 }
 // Thresholds per indicator → 'good' | 'ok' | 'bad' | 'none' (no value) | 'info'.
 function grade(kind, v, c = {}) {
  if (kind === 'decoder') return v === 'hardware' ? 'good' : v === 'software' ? 'bad' : 'none';
  if (kind === 'warn') return v === 'error' ? 'bad' : v === 'warn' ? 'ok' : v === 'info' ? 'info' : 'none';
  if (!num(v)) return 'none';
  // lo: lower is better (≤g good, ≤o ok); hi: higher is better (≥g good, ≥o ok).
  const lo = (g, o) => v <= g ? 'good' : v <= o ? 'ok' : 'bad', hi = (g, o) => v >= g ? 'good' : v >= o ? 'ok' : 'bad';
  const T = c.T || 1000 / 60, N = c.N || 60;
  switch (kind) {
   case 'fps': return hi(.97 * N, .9 * N);
   case 'dev': return lo(.08 * T, .18 * T);
   case 'p95': return lo(1.25 * T, 1.6 * T);
   case 'count': return lo(0, 2);
   case 'drops': return lo(0, 5);
   case 'wait': return lo(.5 * T, T);
   case 'rtt': return lo(50, 100);
   case 'buffer': { const r = c.r || 0; return lo(Math.max(40, r + 15), Math.max(60, r + 40)); }
   case 'decode': return lo(9, 12);
   case 'gpu': { const L = c.L || 10; return lo(.66 * L, L); }
   // Fence estimate (no GPU timer): time until the GPU finished a frame. Frames overlap in the GPU queue,
   // so a frame can take longer than its interval without losing FPS; over two intervals it falls behind.
   case 'gpu-est': return lo(T, 2 * T);
   case 'total': return lo(70, 110);
   case 'bitrate': return c.height >= 1000 ? hi(12, 7) : hi(6, 3.5);
   // QP 28 is the neutral level of the compression adaptation: typical streams read good.
   case 'qp': return lo(30, 36);
   case 'loss': return v < .2 ? 'good' : v <= 2 ? 'ok' : 'bad';
   case 'height': return hi(1000, 700);
  }
  return 'none';
 }
 const RANK = {none: 0, good: 1, info: 1, ok: 2, bad: 3};
 // Worst of the given grades by RANK (bad > ok > good/info > none).
 function worst(...grades) { let w = 'none'; for (const g of grades) if (RANK[g] > RANK[w]) w = g; return w; }
 // Displayed grades: a worse grade shows after it was computed on 2 consecutive ticks (~1 s); a better
 // one, and to or from 'none', at once, so a recovered value is never painted bad (e.g. "0,0%" in red).
 // Call .tick() once per refresh; within a tick a key always returns the same grade.
 function createHysteresis() {
  const state = new Map(), memo = new Map();
  // Displayed grade for key: holds a worsening until it repeats on the next tick; memoized per tick.
  const g = (key, grade) => {
   if (memo.has(key)) return memo.get(key);
   let s = state.get(key), out;
   if (!s) { state.set(key, {shown: grade, pend: null}); out = grade; }
   else if (grade === s.shown) { s.pend = null; out = grade; }
   else if (grade === 'none' || s.shown === 'none' || s.pend === grade || RANK[grade] < RANK[s.shown]) { s.shown = grade; s.pend = null; out = grade; }
   else { s.pend = grade; out = s.shown; }
   memo.set(key, out);
   return out;
  };
  g.tick = () => memo.clear();
  g.reset = () => { state.clear(); memo.clear(); };
  return g;
 }
 // Estimated video delay (audit C10): network round trip, jitter buffer, decode, treatment and Fluidez wait, a sum of
 // means and percentiles of different windows that may overlap. Not a measurement, and not the input lag.
 function latency() {
  const n = status.net, on = api.active, v = k => n && num(n[k]) ? n[k] : null;
  const rtt = v('rttMs'), buffer = v('bufferMs'), decode = v('decodeMs');
  // Without a GPU timer, the fence estimate's median: the time until the GPU finished the frame.
  const gpu = !on ? 0 : status.measurement === 'gpu' ? (num(status.gpuP95) ? status.gpuP95 : 0) : num(status.gpuEstimate?.p50) ? status.gpuEstimate.p50 : 0;
  const wait = on && status.fluidity && num(status.fluidity.extraMs) ? status.fluidity.extraMs : 0;
  return {rtt, buffer, decode, gpu, wait, total: rtt === null ? null : rtt + (buffer || 0) + (decode || 0) + gpu + wait};
 }
 // Frames the Fluidez pacer dropped per minute (its counter is cumulative per pacer). The window
 // counts at least 10 s, so a single drop right after a start is not read as dozens per minute.
 function dropRate() {
  const s = [];
  return {
   // Adds the cumulative drop counter d; returns drops per minute over the last 60 s (null if d is missing).
   push(d, now = Date.now()) {
    if (!num(d)) { s.length = 0; return null; }
    if (s.length && d < s[s.length - 1][1]) s.length = 0;
    s.push([now, d]);
    while (s.length > 2 && now - s[0][0] > 60000) s.shift();
    if (s.length < 2) return 0;
    return (d - s[0][1]) * 60000 / Math.max(now - s[0][0], 10000);
   },
  };
 }
 // Interval graph: newest at the right edge, 0..2.5T, target line at T, late frames as ticks above it,
 // early frames as ticks below it. sizeCanvas() sets the backing store; this redraws only when the data
 // signature changed.
 function drawSparkline(cv, list, o = {}) {
  const W = cv.width, H = cv.height;
  if (!W || !H || W < 4) return;
  const count = o.count || 240, T = o.T || 1000 / 60, n = Math.min(count, list ? list.length : 0);
  const sig = n + '|' + (n ? list[list.length - 1] + '|' + list[list.length - 2] : '') + '|' + (status.intervalsTotal ?? '') + '|' + T + '|' + !!o.dim + '|' + W + 'x' + H;
  if (cv._bxifSig === sig) return;
  cv._bxifSig = sig;
  const g = cv.getContext('2d');
  if (!g) return;
  const s = (cv._bxifScale || 1) * (o.scale || 1), max = 2.5 * T, pad = Math.max(1, Math.round(s));
  // Canvas y for an interval in ms (clamped to 0..max; max at the top).
  const y = v => pad + (H - 2 * pad) * (1 - Math.min(v, max) / max), line = Math.max(1, Math.round(s));
  g.clearRect(0, 0, W, H);
  g.globalAlpha = o.dim ? .45 : 1;
  const yT = Math.round(y(T));
  if (n < 2) { g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(0, yT - (line >> 1), W, line); g.globalAlpha = 1; return; }
  g.fillStyle = 'rgba(255,255,255,.22)'; g.fillRect(0, yT - (line >> 1), W, line);
  const start = list.length - n, sorted = [];
  for (let i = start; i < list.length; i++) sorted.push(list[i]);
  sorted.sort((a, b) => a - b);
  const median = sorted[n >> 1], step = (W - line) / Math.max(1, count - 1), bad = o.bad || '#ff5f6d', ok = o.ok || '#ffcf5a';
  // Canvas x of sample i: the newest sample sits at the right edge.
  const xAt = i => W - line / 2 - (n - 1 - i) * step;
  g.lineWidth = 1.5 * s; g.lineCap = 'butt';
  for (let i = 0; i < n; i++) {
   const v = list[start + i];
   if (!(v > 1.5 * median || v < .5 * median)) continue;
   const x = Math.round(xAt(i));
   g.strokeStyle = v > median ? bad : ok;
   g.beginPath(); g.moveTo(x, yT); g.lineTo(x, y(v)); g.stroke();
   if (v > max) { g.fillStyle = bad; g.fillRect(x - Math.ceil(1.5 * s), 0, Math.ceil(3 * s), 2); }
  }
  g.beginPath();
  for (let i = 0; i < n; i++) { const x = xAt(i), yy = y(list[start + i]); i ? g.lineTo(x, yy) : g.moveTo(x, yy); }
  g.lineWidth = 1.25 * s; g.lineJoin = 'round'; g.strokeStyle = o.line || 'rgba(230,234,240,.85)'; g.stroke();
  g.globalAlpha = 1;
 }
 // Backing store for a canvas of CSS size w×h, sharp at any devicePixelRatio.
 function sizeCanvas(cv, w, h) {
  const dpr = window.devicePixelRatio || 1, W = Math.max(1, Math.round(w * dpr)), H = Math.max(1, Math.round(h * dpr));
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; cv._bxifSig = null; }
  cv._bxifScale = dpr;
 }
 // Calls fn when devicePixelRatio changes (browser zoom, moving to another screen).
 function watchDpr(fn) {
  let mq = null;
  // (Re)subscribes to a media query for the current devicePixelRatio, dropping the previous one.
  const arm = () => {
   try { mq?.removeEventListener('change', on); mq = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`); mq.addEventListener('change', on); } catch {}
  };
  const on = () => { arm(); fn(); };
  arm();
  return () => { try { mq?.removeEventListener('change', on); } catch {} mq = null; };
 }
 const WORDS = {
  error: {word: 'ERRO', grade: 'bad', tag: ''}, waiting: {word: 'AGUARDANDO', grade: 'none', tag: ''}, idle: {word: 'SEM QUADROS', grade: 'none', tag: ''},
  diagnostic: {word: 'DIAGNÓSTICO', grade: 'info', tag: 'DIAG'}, filtered: {word: 'TRATANDO', grade: 'good', tag: ''},
  cas: {word: 'SÓ NITIDEZ', grade: 'ok', tag: 'NIT'}, original: {word: 'ORIGINAL', grade: 'ok', tag: 'ORIG'},
 };
 // Header pill word and grade for the current state: error, waiting/idle, diagnostic or the comparison mode.
 function stateWord() {
  if (status.mode === 'error') return WORDS.error;
  if (!api.active) return status.mode === 'waiting' ? WORDS.waiting : WORDS.idle;
  if (api.diagnostic) return WORDS.diagnostic;
  return WORDS[settings.mode] || WORDS.filtered;
 }
 const LEVEL = {error: 3, warn: 2, info: 1};
 // One reading of the status with raw grades; panel and HUD apply their own hysteresis.
 function snapshot() {
  const on = api.active, {N, T} = target(), n = status.net, cap = status.capture || {};
  const p = on ? status.pacing : null, o = on ? status.origin : null, fl = on ? status.fluidity : null, lat = latency();
  const s = {on, N, T, net: n, p, o, fl, lat, cap, direct: !!(on && cap.active), fps: on ? status.fpsShown : null, fpsAny: on ? status.fpsShown : n?.fpsReceived ?? null};
  s.gFps = grade('fps', s.fps, s); s.gFpsAny = grade('fps', s.fpsAny, s);
  s.gDev = grade('dev', p?.deviationMs, s); s.gP95 = grade('p95', p?.p95Ms, s); s.gHit = grade('count', p?.hitches);
  s.missed = o && num(o.missed) ? o.missed : null;
  s.gMiss = s.missed === null ? (s.direct ? 'good' : 'none') : grade('count', s.missed);
  s.gSrv = grade('dev', o?.server?.deviationMs, s); s.gArr = o && o.arrivalNetwork === false ? 'none' : grade('dev', o?.arrival?.deviationMs, s);
  s.gWait = fl ? grade('wait', fl.extraMs, s) : 'none';
  s.gRtt = grade('rtt', lat.rtt); s.gBuf = grade('buffer', lat.buffer, {r: settings.smoothing}); s.gDec = grade('decode', lat.decode);
  s.gDecoder = grade('decoder', n?.decoder); s.gTotal = grade('total', lat.total);
  s.gpu = on && status.measurement === 'gpu' && num(status.gpuP95) ? status.gpuP95 : null;
  s.L = settings.gpuBudget || 10; s.gGpu = grade('gpu', s.gpu, {L: s.L});
  s.gpuEst = on && status.measurement !== 'gpu' && num(status.gpuEstimate?.p95) ? status.gpuEstimate.p95 : null; s.gGpuEst = grade('gpu-est', s.gpuEst, {T});
  s.gpuShow = s.gpu !== null ? s.gpu : s.gpuEst; s.gGpuShow = s.gpu !== null ? s.gGpu : s.gGpuEst;
  // GPU load in percent: the whole GPU when the app can read it; otherwise the treatment's measured GPU time against
  // the frame time (gpuPctEst true). The fence estimate is not used: it is the time until the GPU finished the frame,
  // queueing included, and on the Poco F7 with Fluidez it read 190-650% of the frame time. null: no measurement.
  s.gpuMs = s.gpu; s.gpuPctEst = !num(status.gpuBusy); s.gpuPct = !s.gpuPctEst ? status.gpuBusy : s.gpu !== null && T > 0 ? Math.round(s.gpu * 100 / T) : null;
  s.gGpuPct = s.gpuPct === null ? 'none' : s.gpuPct >= 90 ? 'bad' : s.gpuPct >= 75 ? 'ok' : 'good';
  s.gBitrate = grade('bitrate', n?.bitrateMbps, {height: n?.height});
  s.qp = num(status.adaptive?.qpMean) ? status.adaptive.qpMean : n && num(n.qp) ? n.qp : null; s.gQp = grade('qp', s.qp);
  // Bitrate estimate when the browser reports no QP (Android WebView): shown as "≈", never as a QP reading.
  s.qpEst = s.qp === null && status.adaptive?.source === 'bitrate' && num(status.adaptive.qpEstimate) ? status.adaptive.qpEstimate : null;
  s.gLoss = grade('loss', n?.lossPct); s.gHeight = grade('height', n?.height);
  s.gCapture = s.direct ? 'good' : settings.fluidity !== 'off' && settings.capture === 'direct' ? 'ok' : 'none';
  let lv = 0; for (const w of status.warnings || []) lv = Math.max(lv, LEVEL[w.level] || 0);
  s.warnLevel = ['', 'info', 'warn', 'error'][lv]; s.warnCount = (status.warnings || []).length; s.gWarn = grade('warn', s.warnLevel);
  s.overall = worst(s.gFps, s.gDev, s.gHit, s.gMiss, lv === 3 ? 'bad' : 'none');
  return s;
 }
 // Cached writes: touch the DOM only when the value changed.
 function setT(node, s) { if (node._bxifT !== s) { node._bxifT = s; node.textContent = s; } }
 // Cached setAttribute: null/undefined/false removes it, true sets it empty; touches the DOM only on change.
 function setA(node, k, v) {
  const c = node._bxifA || (node._bxifA = {});
  if (c[k] === v) return;
  c[k] = v;
  if (v === null || v === undefined || v === false) node.removeAttribute(k); else node.setAttribute(k, v === true ? '' : v);
 }
 // Cached style.setProperty: touches the DOM only when the value changed.
 function setS(node, prop, v) { const c = node._bxifS || (node._bxifS = {}); if (c[prop] !== v) { c[prop] = v; node.style.setProperty(prop, v); } }
 // Text made of parts [text, grade?]: one <span> per part, created only when the number of parts changes.
 function setParts(el, parts) {
  const kids = el.children;
  if (kids.length !== parts.length) { el.textContent = ''; for (let i = 0; i < parts.length; i++) el.append(doc.createElement('span')); }
  for (let i = 0; i < parts.length; i++) { setT(kids[i], parts[i][0]); setA(kids[i], 'data-g', parts[i][1] || null); }
 }
 api.ui = {ensureStyle, fmt, fmtMs, fmtInt, fmtThousands, target, grade, worst, createHysteresis, latency, dropRate, drawSparkline, sizeCanvas, watchDpr, stateWord, snapshot, setT, setA, setS, setParts, LEVEL};

 /* =============================== Panel style =============================== */
 const CSS = `
.bxif-panel{--bxif-bg0:#141518;--bxif-card:#222428;--bxif-line:#2f3237;--bxif-field:#2c2f35;--bxif-hover:#353941;--bxif-rowfocus:#2a2d33;
 --bxif-t1:#eef0f3;--bxif-tl:#d5d8de;--bxif-t2:#b4b9c2;--bxif-t3:#8a909a;
 --bxif-acc:var(--bx-primary-button-color,#008746);--bxif-acc-hi:var(--bx-primary-button-hover-color,#04b358);
 --bxif-danger:var(--bx-danger-button-color,#c10404);--bxif-danger-t:#ff8a8a;
 --bxif-good:#4fe0d2;--bxif-ok:#ffcf5a;--bxif-bad:#ff5f6d;--bxif-info:#7aa7ff;--bxif-none:#8b919c;
 --bxif-good-bg:rgba(79,224,210,.14);--bxif-ok-bg:rgba(255,207,90,.12);--bxif-bad-bg:rgba(255,95,109,.14);--bxif-info-bg:rgba(122,167,255,.12);--bxif-none-bg:rgba(139,145,156,.12);
 --bxif-ring:0 0 0 2px #1a1b1e,0 0 0 4px #fff;
 --bxif-fs-title:16px;--bxif-fs-ver:11px;--bxif-pill-h:22px;--bxif-fs-pill:11px;--bxif-fs-idx:12px;--bxif-fs-sec:13px;--bxif-fs-sum:13px;--bxif-sec-h:42px;
 --bxif-fs-label:14px;--bxif-fs-val:14px;--bxif-fs-seg:13.5px;--bxif-fs-hint:12.5px;--bxif-fs-read:13px;--bxif-fs-kpi:22px;--bxif-fs-cap:11px;--bxif-fs-sub:11.5px;--bxif-fs-tag:10.5px;
 --bxif-row-h:44px;--bxif-row-px:12px;--bxif-row-py:6px;--bxif-rail-h:34px;--bxif-hit:32px;--bxif-track:4px;--bxif-thumb:18px;--bxif-sw-w:44px;--bxif-sw-h:24px;--bxif-knob:18px;
 --bxif-fs-12:12.5px;--bxif-fs-11:11.5px;--bxif-fs-105:11px;--bxif-fs-10:11px;--bxif-fs-95:11px;--bxif-badge:14px;
 --bxif-chip-h:42px;--bxif-btn-h:38px;--bxif-gap:8px;--bxif-kpi-h:58px;--bxif-spark-h:36px;--bxif-head-h:36px;--bxif-live-px:14px;--bxif-live-py:12px;--bxif-scroll-b:44px}
@media (max-height:500px){.bxif-panel{--bxif-fs-title:15px;--bxif-pill-h:20px;--bxif-fs-pill:10.5px;--bxif-fs-idx:11px;--bxif-fs-sec:12px;--bxif-fs-sum:12px;--bxif-sec-h:38px;
 --bxif-fs-label:13px;--bxif-fs-val:13px;--bxif-fs-seg:12.5px;--bxif-fs-hint:12px;--bxif-fs-read:12.5px;--bxif-fs-kpi:20px;--bxif-fs-cap:11px;--bxif-fs-sub:11px;
 --bxif-fs-12:12px;--bxif-fs-11:11.5px;--bxif-fs-105:11px;--bxif-fs-10:11px;--bxif-fs-95:11px;--bxif-fs-tag:10.5px;
 --bxif-row-h:40px;--bxif-row-py:4px;--bxif-rail-h:32px;--bxif-hit:28px;--bxif-thumb:16px;--bxif-sw-w:40px;--bxif-sw-h:22px;--bxif-knob:16px;
 --bxif-chip-h:40px;--bxif-btn-h:36px;--bxif-kpi-h:52px;--bxif-spark-h:32px;--bxif-head-h:32px;--bxif-live-px:12px;--bxif-live-py:10px}}
/* Touch on the phone: every target at least 40 px tall, so near-miss taps stay in their own row. */
@media (max-height:500px) and (pointer:coarse){.bxif-panel{--bxif-rail-h:44px;--bxif-hit:42px;--bxif-thumb:22px;--bxif-row-h:50px;--bxif-sec-h:44px;--bxif-btn-h:42px;--bxif-chip-h:44px;--bxif-sw-w:46px;--bxif-sw-h:26px;--bxif-knob:20px}
 .bxif-panel .bxif-btn-sm{min-height:40px}}
@media (min-height:900px){.bxif-panel{--bxif-ring:0 0 0 2px #1a1b1e,0 0 0 5px #fff;
 --bxif-fs-title:21px;--bxif-fs-ver:14px;--bxif-pill-h:28px;--bxif-fs-pill:14px;--bxif-fs-idx:15px;--bxif-fs-sec:16px;--bxif-fs-sum:16px;--bxif-sec-h:52px;
 --bxif-fs-label:17px;--bxif-fs-val:17px;--bxif-fs-seg:16px;--bxif-fs-hint:15px;--bxif-fs-read:16px;--bxif-fs-kpi:28px;--bxif-fs-cap:14px;--bxif-fs-sub:14px;--bxif-fs-tag:13px;
 --bxif-row-h:56px;--bxif-row-px:16px;--bxif-row-py:8px;--bxif-rail-h:44px;--bxif-hit:40px;--bxif-track:6px;--bxif-thumb:24px;--bxif-sw-w:52px;--bxif-sw-h:28px;--bxif-knob:22px;
 --bxif-fs-12:16px;--bxif-fs-11:14px;--bxif-fs-105:14px;--bxif-fs-10:14px;--bxif-fs-95:14px;--bxif-badge:18px;
 --bxif-chip-h:52px;--bxif-btn-h:48px;--bxif-gap:12px;--bxif-kpi-h:72px;--bxif-spark-h:48px;--bxif-head-h:44px;--bxif-live-px:16px;--bxif-live-py:14px;--bxif-scroll-b:56px}}
.bxif-panel,.bxif-panel *,.bxif-panel *::before,.bxif-panel *::after{box-sizing:border-box}
.bxif-panel{display:flex;flex-direction:column;gap:var(--bxif-gap);margin:12px 0 16px;text-align:left;font-family:var(--bx-title-font,Bahnschrift,Arial,Roboto,sans-serif);font-size:13px;line-height:1.3;font-weight:400;
 color:var(--bxif-t1);user-select:none;-webkit-user-select:none;font-variant-numeric:tabular-nums lining-nums;-webkit-tap-highlight-color:transparent;letter-spacing:normal;text-transform:none;min-width:0;max-width:100%}
.bxif-panel b{font-weight:600}
:where(.bxif-panel) button{-webkit-appearance:none;appearance:none;margin:0;border:0;background:none;color:inherit;font:inherit;text-align:inherit;letter-spacing:inherit;text-transform:none;cursor:pointer;outline:none}
.bxif-panel input,.bxif-panel button{scroll-margin-top:calc(var(--bxif-sticky,72px) + 8px);scroll-margin-bottom:var(--bxif-scroll-b)}
.bxif-panel [data-hide]{display:none!important}
.bxif-panel [data-g=good]{color:var(--bxif-good)}.bxif-panel [data-g=ok]{color:var(--bxif-ok)}.bxif-panel [data-g=bad]{color:var(--bxif-bad)}
.bxif-panel [data-g=info]{color:var(--bxif-info)}.bxif-panel [data-g=none]{color:var(--bxif-t3)}.bxif-panel [data-g=lab]{color:var(--bxif-t2)}.bxif-panel [data-g=dim]{color:var(--bxif-t3)}
.bxif-meta [data-g=good],.bxif-lines [data-g=good],.bxif-legend [data-g=good],.bxif-total [data-g=good],.bxif-out [data-g=good],.bxif-pipe-v[data-g=good]{color:inherit}
.bxif-dot{display:inline-block;flex:none;width:8px;height:8px;border-radius:50%;background:currentColor}
[data-g=ok]>.bxif-dot{border-radius:1.5px;transform:rotate(45deg) scale(.82)}
[data-g=bad]>.bxif-dot{width:9px;border-radius:0;clip-path:polygon(50% 0,100% 100%,0 100%)}
[data-g=info]>.bxif-dot{background:none;box-shadow:inset 0 0 0 2px currentColor}
[data-g=none]>.bxif-dot{background:none;box-shadow:inset 0 0 0 1.5px currentColor}
/* header */
.bxif-head{display:flex;align-items:center;gap:10px;min-height:var(--bxif-head-h);padding:0 2px 0 2px}
.bxif-title{flex:1;min-width:0;display:flex;align-items:baseline;gap:8px;white-space:nowrap;overflow:hidden}
.bxif-name{font-size:var(--bxif-fs-title);font-weight:700;color:var(--bxif-t1);overflow:hidden;text-overflow:ellipsis}
.bxif-ver{font-size:var(--bxif-fs-ver);font-weight:600;color:var(--bxif-t3)}
.bxif-pill{flex:none;display:inline-flex;align-items:center;gap:7px;height:var(--bxif-pill-h);padding:0 11px 0 9px;border-radius:999px;background:var(--bxif-none-bg);color:var(--bxif-none);
 font-size:var(--bxif-fs-pill);font-weight:700;letter-spacing:.07em;text-transform:uppercase;white-space:nowrap}
.bxif-pill[data-g=good]{background:var(--bxif-good-bg)}.bxif-pill[data-g=ok]{background:var(--bxif-ok-bg)}.bxif-pill[data-g=bad]{background:var(--bxif-bad-bg)}.bxif-pill[data-g=info]{background:var(--bxif-info-bg)}
.bxif-pill .bxif-dot{width:7px;height:7px}
/* warnings */
.bxif-warns{display:flex;flex-direction:column;gap:6px}
.bxif-warn{display:flex;align-items:center;gap:10px;min-height:28px;padding:7px 8px 7px 12px;border-radius:8px;background:var(--bxif-ok-bg);color:var(--bxif-ok);box-shadow:inset 3px 0 0 currentColor}
.bxif-warn[data-level=error]{background:var(--bxif-bad-bg);color:var(--bxif-bad)}.bxif-warn[data-level=info]{background:var(--bxif-info-bg);color:var(--bxif-info)}
.bxif-badge{flex:none;align-self:flex-start;margin-top:1px;width:var(--bxif-badge);height:var(--bxif-badge);border-radius:50%;background:currentColor;font-style:normal;font-size:calc(var(--bxif-badge) - 4px);font-weight:800;line-height:var(--bxif-badge);text-align:center}
.bxif-badge::before{content:attr(data-c);color:#141518}
.bxif-warn-tx{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.bxif-warn-text{font-size:var(--bxif-fs-12);line-height:1.3;color:var(--bxif-t1)}
.bxif-warn-hint{font-size:var(--bxif-fs-11);line-height:1.3;color:#a3a9b3}
.bxif-panel .bxif-warn-more{align-self:flex-start;min-height:30px;padding:0 12px;border-radius:8px;font-size:var(--bxif-fs-11);font-weight:600;color:var(--bxif-t2)}
.bxif-panel[data-nav="1"] .bxif-warn-more:focus{box-shadow:var(--bxif-ring);background:var(--bxif-rowfocus)}
/* live card */
.bxif-live{background:var(--bxif-bg0);border:1px solid #2c2f36;border-radius:10px;padding:var(--bxif-live-py) var(--bxif-live-px) 2px}
.bxif-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));min-height:var(--bxif-kpi-h)}
.bxif-kpi{display:flex;flex-direction:column;justify-content:space-between;gap:3px;min-width:0;padding:0 0 0 12px}
.bxif-kpi:first-child{padding-left:0}.bxif-kpi+.bxif-kpi{border-left:1px solid #2c2f36}
.bxif-kpi-cap{display:flex;align-items:center;gap:5px;font-size:var(--bxif-fs-cap);font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--bxif-t3);white-space:nowrap;overflow:hidden}
.bxif-kpi-cap .bxif-dot{width:7px;height:7px}.bxif-kpi-cap [data-g=bad]>.bxif-dot{width:8px}
.bxif-kpi-val{font-size:var(--bxif-fs-kpi);font-weight:600;line-height:1;white-space:nowrap;color:var(--bxif-t1);letter-spacing:-.01em;overflow:hidden}
.bxif-unit{font-size:max(10px,.5em);font-weight:600;color:var(--bxif-t3);margin-left:2px;letter-spacing:0}
.bxif-kpi-sub{font-size:var(--bxif-fs-sub);color:var(--bxif-t3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bxif-spark{position:relative;height:var(--bxif-spark-h);margin-top:4px}
.bxif-spark canvas{display:block;width:100%;height:100%}
.bxif-spark-cap{display:flex;justify-content:space-between;margin-top:12px;font-size:var(--bxif-fs-95);line-height:1.1;font-weight:700;letter-spacing:.08em;color:var(--bxif-t3)}
.bxif-spark-t{font-weight:600;letter-spacing:0}
.bxif-meta{margin-top:10px;font-size:var(--bxif-fs-read);line-height:1.35;color:var(--bxif-t1);display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.bxif-meta[data-idle]{-webkit-line-clamp:3;color:var(--bxif-t2)}
.bxif-meta>span:first-child[data-g=lab]{display:block;margin-bottom:2px}
.bxif-hr{height:1px;background:#2c2f36;margin:10px 0 2px}
.bxif-live .bxif-row{padding-left:0;padding-right:0}
.bxif-live .bxif-row+.bxif-row{border-top:0}
.bxif-panel[data-nav="1"] .bxif-live .bxif-row:focus-within{padding-left:10px;padding-right:10px;margin:0 -10px;border-radius:6px}
/* sections */
.bxif-sec{background:var(--bxif-card);border:1px solid var(--bxif-line);border-radius:10px}
.bxif-sec-head,.bxif-sub-head{display:flex;align-items:center;gap:10px;width:100%;min-height:var(--bxif-sec-h);padding:0 14px 0 13px;border-radius:9px;transition:background-color .1s}
.bxif-sec[data-open]>.bxif-sec-head{border-radius:9px 9px 0 0;box-shadow:inset 3px 0 0 var(--bxif-acc-hi),inset 0 -1px 0 var(--bxif-line)}
.bxif-sec-idx{flex:none;min-width:2ch;font-size:var(--bxif-fs-idx);font-weight:600;color:var(--bxif-t3)}
.bxif-sec-title{flex:none;font-size:var(--bxif-fs-sec);font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--bxif-t1);white-space:nowrap}
.bxif-sec-sum{flex:1;min-width:0;text-align:right;font-size:var(--bxif-fs-sum);font-weight:500;color:var(--bxif-t2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bxif-chev{flex:none;width:8px;height:8px;margin:0 2px 0 4px;border-right:2px solid var(--bxif-t2);border-bottom:2px solid var(--bxif-t2);transform:translateY(-2px) rotate(45deg);transition:transform .15s}
[data-open]>.bxif-sec-head .bxif-chev,.bxif-sub-head[aria-expanded=true] .bxif-chev{transform:translateY(2px) rotate(225deg)}
.bxif-sec-body{display:none;padding:4px 0 8px}
.bxif-sec[data-open]>.bxif-sec-body{display:block}
.bxif-panel[data-nav="1"] .bxif-sec-head:focus,.bxif-panel[data-nav="1"] .bxif-sub-head:focus{box-shadow:var(--bxif-ring);background:var(--bxif-rowfocus)}
.bxif-panel[data-nav="1"] .bxif-sec[data-open]>.bxif-sec-head:focus{box-shadow:var(--bxif-ring),inset 3px 0 0 var(--bxif-acc-hi)}
.bxif-sec-body>.bxif-row+.bxif-row{border-top:1px solid rgba(255,255,255,.05)}
/* rows */
.bxif-row{position:relative;display:grid;grid-template-columns:minmax(104px,34%) minmax(0,1fr) auto;column-gap:12px;align-items:center;min-height:var(--bxif-row-h);padding:var(--bxif-row-py) var(--bxif-row-px);transition:background-color .1s}
.bxif-lab{grid-column:1;grid-row:1;min-width:0;font-size:var(--bxif-fs-label);font-weight:500;line-height:1.2;color:var(--bxif-tl);overflow-wrap:break-word}
.bxif-lab-sub{display:block;margin-top:2px;font-size:var(--bxif-fs-sub);font-weight:400;color:var(--bxif-t3)}
.bxif-ctl{grid-column:2/-1;grid-row:1;min-width:0}
.bxif-has-val>.bxif-ctl{grid-column:2}
.bxif-val{grid-column:3;grid-row:1;width:52px;text-align:right;font-size:var(--bxif-fs-val);font-weight:600;line-height:1.15;color:var(--bxif-t1);white-space:nowrap}
.bxif-v2{display:block;margin-top:1px;font-size:var(--bxif-fs-105);font-weight:500;color:var(--bxif-t2)}
.bxif-hint,.bxif-out,.bxif-x{grid-column:1/-1;min-width:0}
.bxif-hint{display:none;margin:6px 0 2px;font-size:var(--bxif-fs-hint);line-height:1.35;color:var(--bxif-t2)}
.bxif-row:focus-within>.bxif-hint,.bxif-row[data-disabled]>.bxif-hint{display:block}
.bxif-out{margin-top:6px;font-size:var(--bxif-fs-read);line-height:1.35;color:var(--bxif-t2)}
.bxif-row>.bxif-out:last-child{margin-bottom:2px}
.bxif-stack{grid-template-columns:minmax(0,1fr) auto}
.bxif-stack>.bxif-ctl{grid-column:1/-1;grid-row:2;margin-top:8px}
.bxif-stack>.bxif-val{grid-column:2;width:auto}
.bxif-panel[data-nav="1"] .bxif-row:focus-within{background:var(--bxif-rowfocus);box-shadow:inset 3px 0 0 var(--bxif-acc-hi)}
.bxif-row[data-disabled]>.bxif-ctl{opacity:.45}
.bxif-row[data-disabled] .bxif-seg-opt,.bxif-row[data-disabled] .bxif-slider{pointer-events:none}
@media (min-height:900px){.bxif-row{grid-template-columns:minmax(0,1fr) auto}
 .bxif-row>.bxif-ctl{grid-column:1/-1;grid-row:2;margin-top:8px}.bxif-row>.bxif-val{grid-column:2;width:auto;min-width:64px}
 .bxif-sec-head{gap:8px}.bxif-sec-title{letter-spacing:.05em}.bxif-kpi-cap,.bxif-cap,.bxif-pipe-k,.bxif-spark-cap{letter-spacing:.02em}.bxif-kpi{padding-left:10px}.bxif-kpi-cap{font-size:13px;gap:4px}}
.bxif-tag{display:inline-block;vertical-align:1px;margin-left:6px;padding:0 4px;border:1px solid #3a3f48;border-radius:4px;font-size:var(--bxif-fs-tag);font-weight:700;letter-spacing:.06em;line-height:1.5;color:var(--bxif-t2);text-transform:uppercase;white-space:nowrap}
.bxif-tag[data-g=ok]{border-color:rgba(255,207,90,.5)}
/* segmented choice */
.bxif-seg{position:relative;display:grid;grid-template-columns:repeat(var(--n),minmax(0,1fr));height:var(--bxif-rail-h);padding:2px;border-radius:8px;background:var(--bxif-bg0);box-shadow:inset 0 0 0 1px #1d1f23}
.bxif-panel input.bxif-in{position:absolute;inset:0;margin:0;padding:0;opacity:0;pointer-events:none;width:100%;height:100%;min-width:0;-webkit-appearance:none;appearance:none;background:none;border:0;z-index:0}
.bxif-seg-thumb{position:absolute;top:2px;bottom:2px;left:2px;width:calc((100% - 4px)/var(--n));transform:translateX(calc(var(--i)*100%));border-radius:6px;background:var(--bxif-acc);box-shadow:0 1px 2px rgba(0,0,0,.35);transition:transform .14s cubic-bezier(.2,.8,.2,1)}
.bxif-seg[data-none] .bxif-seg-thumb{display:none}
.bxif-seg-opt{position:relative;z-index:1;display:flex;align-items:center;justify-content:center;min-width:0;padding:0 5px;border-radius:6px;font-size:var(--bxif-fs-seg);font-weight:600;line-height:1.1;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--bxif-t2);cursor:pointer;transition:color .1s,background-color .1s}
.bxif-seg-opt>span{min-width:0;overflow:hidden;text-overflow:ellipsis}
.bxif-seg-opt[data-on]{color:#fff}
@media (hover:hover){.bxif-seg-opt:not([data-on]):hover,.bxif-step-arr:hover{background:var(--bxif-hover)}.bxif-btn:not(:disabled):hover{filter:brightness(1.12)}.bxif-sec-head:hover,.bxif-sub-head:hover{background:#272a2f}.bxif-chip:not([aria-pressed=true]):hover{background:var(--bxif-hover)}}
.bxif-panel[data-nav="1"] .bxif-seg:focus-within{box-shadow:var(--bxif-ring)}
.bxif-step{display:flex;align-items:center}
.bxif-step-arr{position:relative;z-index:1;flex:none;width:32px;height:100%;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:600;color:var(--bxif-t2);cursor:pointer}
.bxif-step-val{flex:1;min-width:0;text-align:center;font-size:var(--bxif-fs-seg);font-weight:600;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bxif-corner{position:relative;display:inline-block;vertical-align:middle;width:22px;height:14px;border:2px solid currentColor;border-radius:3px}
.bxif-corner::after{content:'';position:absolute;width:6px;height:4px;border-radius:1px;background:currentColor}
.bxif-corner[data-c=top-left]::after{top:1px;left:1px}.bxif-corner[data-c=top-right]::after{top:1px;right:1px}
.bxif-corner[data-c=bottom-left]::after{bottom:1px;left:1px}.bxif-corner[data-c=bottom-right]::after{bottom:1px;right:1px}
/* slider */
.bxif-slider{position:relative;height:var(--bxif-hit);display:flex;align-items:center;touch-action:pan-y;cursor:pointer;border-radius:999px;--bxif-fill:calc(var(--bxif-thumb)/2 + (100% - var(--bxif-thumb))*var(--p))}
.bxif-panel input.bxif-range{position:relative;z-index:1;display:block;width:100%;height:100%;margin:0;padding:0;opacity:1;pointer-events:none;background:none;border:0;-webkit-appearance:none;appearance:none}
.bxif-range::-webkit-slider-runnable-track{height:var(--bxif-track);border-radius:999px;background:linear-gradient(90deg,var(--bxif-acc-hi) var(--bxif-fill),#3a3e45 var(--bxif-fill))}
.bxif-range::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:var(--bxif-thumb);height:var(--bxif-thumb);margin-top:calc((var(--bxif-track) - var(--bxif-thumb))/2);border-radius:50%;background:#f2f4f7;border:2px solid var(--bxif-acc);box-shadow:0 1px 3px rgba(0,0,0,.55)}
.bxif-range::-moz-range-track{height:var(--bxif-track);border-radius:999px;background:#3a3e45}
.bxif-range::-moz-range-progress{height:var(--bxif-track);border-radius:999px;background:var(--bxif-acc-hi)}
.bxif-range::-moz-range-thumb{width:var(--bxif-thumb);height:var(--bxif-thumb);border-radius:50%;background:#f2f4f7;border:2px solid var(--bxif-acc);box-shadow:0 1px 3px rgba(0,0,0,.55)}
.bxif-panel[data-nav="1"] .bxif-slider:focus-within{box-shadow:var(--bxif-ring)}
.bxif-notch,.bxif-ghost{position:absolute;z-index:0;top:50%;width:2px;border-radius:1px;pointer-events:none;left:calc(var(--bxif-thumb)/2 + (100% - var(--bxif-thumb))*var(--nf) - 1px)}
.bxif-notch{height:12px;margin-top:-6px;background:#8a909a}
.bxif-ghost{height:16px;margin-top:-8px;background:var(--bxif-info)}
/* switch */
.bxif-sw{position:relative;display:inline-flex;align-items:center;gap:10px;min-height:var(--bxif-hit);padding-right:4px;vertical-align:middle;cursor:pointer}
.bxif-sw-pill{position:relative;flex:none;width:var(--bxif-sw-w);height:var(--bxif-sw-h);border-radius:999px;background:#3a3e45;transition:background-color .1s}
.bxif-sw-knob{position:absolute;top:50%;left:calc((var(--bxif-sw-h) - var(--bxif-knob))/2);width:var(--bxif-knob);height:var(--bxif-knob);margin-top:calc(var(--bxif-knob)/-2);border-radius:50%;background:#c9cdd4;box-shadow:0 1px 2px rgba(0,0,0,.4);transition:transform .14s cubic-bezier(.2,.8,.2,1)}
.bxif-sw[data-on] .bxif-sw-pill{background:var(--bxif-acc)}
.bxif-sw[data-on] .bxif-sw-knob{background:#fff;transform:translateX(calc(var(--bxif-sw-w) - var(--bxif-sw-h)))}
.bxif-sw-tx{font-size:var(--bxif-fs-val);font-weight:600;color:var(--bxif-t2)}
.bxif-sw[data-on] .bxif-sw-tx{color:var(--bxif-t1)}
.bxif-panel[data-nav="1"] .bxif-sw:focus-within .bxif-sw-pill{box-shadow:var(--bxif-ring)}
/* buttons and chips */
.bxif-btn{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:var(--bxif-btn-h);padding:0 14px;border-radius:8px;background:var(--bxif-field);color:var(--bxif-t1);
 font-size:var(--bxif-fs-seg);font-weight:600;line-height:1.2;text-align:center;overflow:hidden;transition:background-color .1s}
.bxif-panel .bxif-btn-primary{background:var(--bxif-acc);color:#fff}
.bxif-panel .bxif-btn-danger{background:transparent;box-shadow:inset 0 0 0 1px var(--bxif-danger);color:var(--bxif-danger-t)}
.bxif-panel .bxif-btn-danger[data-armed]{background:var(--bxif-danger);color:#fff}
.bxif-panel .bxif-btn-out{background:transparent;box-shadow:inset 0 0 0 1px var(--bxif-acc-hi);color:var(--bxif-t1)}
.bxif-panel .bxif-btn-sm{flex:none;min-height:30px;padding:0 10px;font-size:var(--bxif-fs-12);white-space:nowrap}
.bxif-btn:disabled{opacity:.45;cursor:default}
.bxif-panel[data-nav="1"] .bxif-btn:focus{box-shadow:var(--bxif-ring);background:#3a3e45}
.bxif-panel[data-nav="1"] .bxif-btn-primary:focus{background:var(--bxif-acc-hi)}
.bxif-panel[data-nav="1"] .bxif-btn-danger:focus{box-shadow:var(--bxif-ring),inset 0 0 0 1px var(--bxif-danger);background:rgba(193,4,4,.18)}
.bxif-panel[data-nav="1"] .bxif-btn-danger[data-armed]:focus{background:var(--bxif-danger)}
.bxif-count{position:absolute;left:0;right:0;bottom:0;height:3px;background:rgba(255,255,255,.75);transform-origin:left;transform:scaleX(0)}
.bxif-btn[data-armed] .bxif-count{transform:scaleX(1)}
.bxif-btn[data-armed] .bxif-count[data-run]{transform:scaleX(0);transition:transform 4s linear}
.bxif-chips{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px}
.bxif-chip{display:flex;align-items:center;justify-content:center;min-width:0;min-height:var(--bxif-chip-h);padding:3px 4px;border-radius:8px;background:var(--bxif-field);box-shadow:inset 0 0 0 1px transparent;
 font-size:var(--bxif-fs-seg);font-weight:600;line-height:1.12;text-align:center;color:var(--bxif-t1);overflow-wrap:anywhere;transition:background-color .1s}
.bxif-panel .bxif-chip[aria-pressed=true]{background:var(--bxif-acc);box-shadow:inset 0 0 0 1px var(--bxif-acc-hi);color:#fff}
.bxif-panel[data-nav="1"] .bxif-chip:focus{box-shadow:var(--bxif-ring)}
.bxif-panel[data-nav="1"] .bxif-chip:not([aria-pressed=true]):focus{background:#3a3e45}
.bxif-desc{margin-top:8px;min-height:2.7em;font-size:var(--bxif-fs-12);line-height:1.35;color:var(--bxif-t2);display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.bxif-pick{font-size:var(--bxif-fs-val);font-weight:600;color:var(--bxif-t1);text-align:right}
.bxif-panel .bxif-status{font-size:var(--bxif-fs-read);font-weight:500;color:var(--bxif-t2);white-space:normal}
/* verdict, pipeline, meters */
.bxif-verdict{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;column-gap:10px;min-height:44px;margin:8px var(--bxif-row-px) 4px;padding:6px 8px 6px 12px;border-radius:8px;background:var(--bxif-none-bg);color:var(--bxif-none)}
.bxif-verdict[data-g=good]{background:var(--bxif-good-bg)}.bxif-verdict[data-g=ok]{background:var(--bxif-ok-bg)}.bxif-verdict[data-g=bad]{background:var(--bxif-bad-bg)}.bxif-verdict[data-g=info]{background:var(--bxif-info-bg)}
.bxif-verdict-tx{font-size:var(--bxif-fs-12);line-height:1.35;color:var(--bxif-t1);display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.bxif-verdict .bxif-btn[data-off]{visibility:hidden}
.bxif-cap{margin:12px var(--bxif-row-px) 0;font-size:var(--bxif-fs-10);font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--bxif-t3)}
.bxif-pipe{display:grid;grid-template-columns:minmax(0,1fr) 14px minmax(0,1fr) 14px minmax(0,1fr);margin:6px var(--bxif-row-px) 0}
.bxif-pipe-cell{display:flex;flex-direction:column;align-items:center;gap:2px;min-width:0;padding:7px 4px 6px;border-radius:8px;background:var(--bxif-bg0)}
.bxif-pipe-k{font-size:var(--bxif-fs-10);font-weight:700;letter-spacing:.08em;color:var(--bxif-t3)}
.bxif-pipe-v{font-size:calc(var(--bxif-fs-val) + 3px);font-weight:600;line-height:1.1;color:var(--bxif-t1)}
.bxif-pipe-s{font-size:var(--bxif-fs-sub);color:var(--bxif-t3);white-space:nowrap}
.bxif-pipe-arr{align-self:center;justify-self:center;width:7px;height:7px;margin-left:-3px;border-top:2px solid #4b5059;border-right:2px solid #4b5059;transform:rotate(45deg)}
.bxif-lines{margin:8px var(--bxif-row-px) 2px;display:flex;flex-direction:column;gap:3px;font-size:var(--bxif-fs-read);line-height:1.35;color:var(--bxif-t1)}
.bxif-meter{position:relative;height:6px;margin-top:8px;border-radius:999px;background:var(--bxif-bg0)}
.bxif-meter-fill{position:absolute;left:0;top:0;bottom:0;width:100%;border-radius:999px;background:currentColor;transform-origin:left;transform:scaleX(0)}
.bxif-meter-clip{position:absolute;top:-4px;bottom:-4px;left:-1px;right:-1px;overflow:hidden;pointer-events:none}
.bxif-meter-pos{position:absolute;top:4px;bottom:4px;left:1px;right:1px}
.bxif-meter-tick{position:absolute;left:-1px;top:-3px;width:2px;height:12px;border-radius:1px;background:#fff;box-shadow:0 0 0 1px rgba(20,21,24,.7)}
.bxif-qp-track{position:relative;height:6px;border-radius:999px;background:linear-gradient(90deg,rgba(79,224,210,.35),rgba(255,207,90,.35) 50%,rgba(255,95,109,.35)),var(--bxif-bg0)}
.bxif-qp-cap{display:flex;justify-content:space-between;margin-top:5px;font-size:var(--bxif-fs-10);color:var(--bxif-t3)}
.bxif-x{margin-top:8px}
.bxif-stackbar{display:flex;gap:1px;height:8px;margin-top:8px;border-radius:3px;overflow:hidden;background:var(--bxif-bg0)}
.bxif-stackbar>span{flex:0 1 0;min-width:0}
.bxif-stackbar>span:nth-child(1){background:#5aa9ff}.bxif-stackbar>span:nth-child(2){background:#b48cff}.bxif-stackbar>span:nth-child(3){background:#ff9f5a}.bxif-stackbar>span:nth-child(4){background:#5fd38d}
.bxif-stackbar>span:nth-child(5){background:repeating-linear-gradient(45deg,#e879c6 0 2px,transparent 2px 4px)}
.bxif-legend{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 14px;margin-top:8px;font-size:var(--bxif-fs-read)}
.bxif-legend>div{display:flex;align-items:center;gap:7px;min-width:0;white-space:nowrap}
.bxif-legend>div>span:nth-child(2){flex:1;min-width:0;color:var(--bxif-t2);overflow:hidden;text-overflow:ellipsis}
.bxif-sw-i{flex:none;width:9px;height:9px;border-radius:2px}
.bxif-legend>div:nth-child(1) .bxif-sw-i{background:#5aa9ff}.bxif-legend>div:nth-child(2) .bxif-sw-i{background:#b48cff}.bxif-legend>div:nth-child(3) .bxif-sw-i{background:#ff9f5a}
.bxif-legend>div:nth-child(4) .bxif-sw-i{background:#5fd38d}.bxif-legend>div:nth-child(5) .bxif-sw-i{background:repeating-linear-gradient(45deg,#e879c6 0 2px,transparent 2px 4px);box-shadow:inset 0 0 0 1px #e879c6}
.bxif-total{display:flex;align-items:baseline;justify-content:space-between;gap:10px;font-size:var(--bxif-fs-label);font-weight:500;color:var(--bxif-tl)}
.bxif-total b{font-size:calc(var(--bxif-fs-val) + 2px);font-weight:600;white-space:nowrap}
.bxif-foot{font-size:var(--bxif-fs-11);color:var(--bxif-t3);margin-top:8px}
.bxif-btns{display:flex;flex-direction:column;gap:8px}
.bxif-btns>.bxif-btn{width:100%}
.bxif-panel textarea.bxif-copy{display:block;width:100%;margin:0;padding:8px;border:0;border-radius:8px;background:var(--bxif-bg0);color:var(--bxif-t1);font:var(--bxif-fs-11)/1.35 var(--bx-monospaced-font,Consolas,monospace);resize:vertical;user-select:text;-webkit-user-select:text;outline:none}
.bxif-sub{margin:6px var(--bxif-row-px) 0;border-top:1px solid rgba(255,255,255,.05)}
.bxif-sub .bxif-sub-head{padding:0 2px;min-height:calc(var(--bxif-sec-h) - 2px);font-size:var(--bxif-fs-label);font-weight:500;color:var(--bxif-tl)}
.bxif-sub .bxif-sub-head>span{flex:1}
.bxif-about{display:flex;flex-direction:column;gap:8px;padding:2px 2px 6px}
.bxif-about p{margin:0;font-size:var(--bxif-fs-12);line-height:1.4;color:var(--bxif-t2)}
.bxif-foot-line{padding:0 2px;font-size:var(--bxif-fs-11);color:var(--bxif-t3)}
.bx-settings-row.bxif-native-muted>:not(.bx-settings-label){opacity:.45}
.bx-settings-row.bxif-native-muted .bx-settings-label{color:#9ea4ae}
.bx-settings-row.bxif-native-muted .bx-settings-label::after{content:attr(data-bxif-note);display:block;margin-top:2px;font-size:12px;font-weight:400;color:#b4b9c2}
@media (prefers-reduced-motion:reduce){.bxif-panel *{transition:none!important;animation:none!important}}
`;

 /* =============================== Panel model =============================== */
 // Heavy settings rebuild textures or restart the capture/pacer: leading edge plus one trailing update.
 const HEAVY = new Set(['fluidity', 'capture', 'output', 'gpuBudget', 'spatialMode']);
 const SYNC_KEYS = ['mode', 'sharpness', 'sharpening', 'scaler', 'output', 'adaptive', 'fluidity', 'capture', 'smoothing', 'gpuBudget', 'spatialMode', 'hud', 'hudPosition', 'cleanup', 'deband', 'chroma', 'detail', 'temporal', 'antialias', 'neural', 'desynchronized', 'renderer', 'streamResolution', 'preventDrops'];
 const TREAT = ['cleanup', 'deband', 'chroma', 'detail', 'temporal', 'antialias', 'neural'];
 const UI_KEY = 'BxImageFilter.ui.v1';
 const phoneTier = (() => { try { return matchMedia('(max-height:500px)').matches; } catch { return false; } })();
 const ui = {open: {fluidez: true, nitidez: !phoneTier, ajuste: false, desempenho: false, ferramentas: false}};
 try { const s = JSON.parse(localStorage.getItem(UI_KEY)); if (s && typeof s.open === 'object') for (const k in ui.open) if (typeof s.open?.[k] === 'boolean') ui.open[k] = s.open[k]; } catch {}
 // Persists the panel UI state (which sections are open) to localStorage.
 const saveUi = () => { try { localStorage.setItem(UI_KEY, JSON.stringify(ui)); } catch {} };

 // Creates an element: props set class/text/style/tabIndex or attributes (null/false skipped); kids are appended.
 function h(tag, props, ...kids) {
  const el = doc.createElement(tag);
  if (props) for (const k in props) {
   const v = props[k];
   if (v === null || v === undefined || v === false) continue;
   if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v; else if (k === 'style') el.style.cssText = v;
   else if (k === 'tabIndex') el.tabIndex = v; else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
 }

 let root = null, lastSnap = null;
 const controls = [], sections = [], heads = [], deferred = new Map(), pending = new Map();
 const G = createHysteresis(), drops = dropRate(), els = {};
 let lastSig = '', nav = '0';
 // A setting's value as the user sees it: a heavy setting's pending (debounced) value, else the stored one.
 const settingValue = k => pending.has(k) ? pending.get(k).value : settings[k];
 // Sets the input mode on data-nav: '1' keyboard/gamepad (focus rings shown), '0' pointer.
 function setNav(v) { if (nav === v) return; nav = v; if (root) root.dataset.nav = v; }

 // Never disable or hide the element holding focus: Better xCloud would jump to the next group.
 function whenUnfocused(el, fn) {
  const a = doc.activeElement;
  if (a && a !== doc.body && el.contains(a)) deferred.set(el, fn); else { deferred.delete(el); fn(); }
 }
 // Runs deferred disable/hide updates whose element no longer holds focus (next: element about to get it).
 function runDeferred(next) { for (const [el, fn] of deferred) if (!(next && el.contains(next))) { deferred.delete(el); fn(); } }
 // Disables a control and marks its row data-disabled, deferred while the row holds focus.
 const setDisabled = (c, flag) => whenUnfocused(c.row, () => { c.input.disabled = flag; setA(c.row, 'data-disabled', flag || null); });
 // Hides an element via data-hide, deferred while it holds focus.
 const setHidden = (el, flag) => whenUnfocused(el, () => setA(el, 'data-hide', flag || null));

 // Applies a setting. Better xCloud fires 'input' even at the clamp ends, and update() resets the GPU
 // adaptation, so an unchanged value is ignored.
 function commit(key, value, ev) {
  if (ev && ev.isTrusted === false) setNav('1');
  const p = pending.get(key);
  if (p) { p.value = value; afterCommit(key); return; }
  if (settings[key] === value) return;
  api.update({[key]: value});
  if (HEAVY.has(key)) pending.set(key, {value, timer: setTimeout(() => flush(key), 250)});
  afterCommit(key);
 }
 // Applies a heavy setting's trailing pending value now and clears its timer.
 function flush(key) {
  const rec = pending.get(key);
  if (!rec) return;
  clearTimeout(rec.timer); pending.delete(key);
  if (settings[key] !== rec.value) api.update({[key]: rec.value});
  afterCommit(key);
 }
 // Presets, restore and suggestions replace values at once: a trailing commit must not undo them.
 function cancelPending() { for (const rec of pending.values()) clearTimeout(rec.timer); pending.clear(); }
 // After a setting change: refreshes dependent controls, the HUD when relevant, the verdict and section summaries.
 function afterCommit(key) {
  updateDependents();
  if (key === 'hud' || key === 'hudPosition' || key === 'reset') api.hud?.update();
  verdict.dirty = true;
  if (lastSnap) updateSummaries(lastSnap);
 }
 // Signature of the synced settings and renderer state; a change means the controls must re-sync.
 const sigOf = () => SYNC_KEYS.map(k => settings[k]).join('|') + '|' + api.diagnostic + '|' + status.desynchronized + '|' + (status.renderer ? status.renderer.active + status.renderer.state + status.renderer.reason : '');
 // Re-syncs every control from settings; periodic skips the focused row (and then leaves the signature stale).
 function syncAll(periodic) {
  const a = doc.activeElement;
  let skipped = false;
  for (const c of controls) { if (periodic && root?.contains(a) && c.row.contains(a)) { skipped = true; continue; } c.sync(); }
  updateDependents();
  if (!skipped) lastSig = sigOf();
 }

 /* ------------------------------ control kit ------------------------------ */
 function labelCell(text, tag, sub) {
  const tx = h('span', {class: 'bxif-lab-tx', text}), tg = h('span', {class: 'bxif-tag', 'data-hide': tag ? null : ''}, tag || '');
  const el = h('div', {class: 'bxif-lab'}, tx, tg, sub ? h('span', {class: 'bxif-lab-sub', text: sub}) : null);
  return {el, tx, tag: tg, setTag(t, g) { setT(tg, t || ''); setA(tg, 'data-hide', t ? null : ''); setA(tg, 'data-g', g || null); }};
 }
 // Builds a settings row: label, control, optional value cell and a hint line; returns {row, hint}.
 function makeRow(key, lab, ctl, extra = {}) {
  const hint = h('div', {class: 'bxif-hint'});
  const row = h('div', {class: 'bxif-row' + (extra.val ? ' bxif-has-val' : '') + (extra.stack ? ' bxif-stack' : ''), 'data-bxif-row': key}, lab.el, h('div', {class: 'bxif-ctl'}, ctl), extra.val || null, hint);
  return {row, hint};
 }
 // Empty output line (data-bxif-out=name) appended to a row for status text.
 const out = (name, cls = 'bxif-out') => h('div', {class: cls, 'data-bxif-out': name});
 // <input type=range> 0..max that backs a choice, slider or switch (focusable, tagged with key and kind).
 const rangeInput = (key, kind, label, max, step, cls = 'bxif-in') => {
  const input = h('input', {class: cls, type: 'range', min: '0', max: String(max), step: String(step), 'aria-label': label, 'data-bxif-key': key, 'data-bxif-kind': kind});
  input.tabIndex = 0;
  return input;
 };

 // CHOICE: a segmented control over a hidden <input type=range min=0 max=n-1 step=1>. Gamepad and
 // keyboard Left/Right step it, A/Enter cycles it, a tap on a segment selects it.
 function choice(o) {
  const n = o.opts.length, values = o.opts.map(x => x[0]), stepper = n > 5;
  const input = rangeInput(o.key, 'choice', o.label, n - 1, 1);
  input.setAttribute('data-bxif-values', values.join(','));
  const thumb = stepper ? null : h('span', {class: 'bxif-seg-thumb', 'aria-hidden': 'true'});
  const optEls = stepper ? [] : o.opts.map((x, i) => h('span', {class: 'bxif-seg-opt', 'data-i': String(i), 'aria-hidden': 'true', tabIndex: -1}, o.icon ? o.icon(x[0]) : h('span', {text: x[1]})));
  const stepVal = stepper ? h('span', {class: 'bxif-step-val', 'aria-hidden': 'true'}) : null;
  const arrows = stepper ? [h('span', {class: 'bxif-step-arr', 'aria-hidden': 'true', tabIndex: -1, text: '‹'}), h('span', {class: 'bxif-step-arr', 'aria-hidden': 'true', tabIndex: -1, text: '›'})] : [];
  const seg = stepper ? h('div', {class: 'bxif-seg bxif-step', style: '--n:1;--i:0'}, input, arrows[0], stepVal, arrows[1]) : h('div', {class: 'bxif-seg', style: `--n:${n};--i:0`}, input, thumb, ...optEls);
  const lab = labelCell(o.label, o.tag, o.sub);
  const {row, hint} = makeRow(o.key, lab, seg, o);
  const get = o.get || (() => settingValue(o.key)), set = o.set || ((v, e) => commit(o.key, v, e));
  let idx = -1, reason = '';
  const c = {key: o.key, input, row, lab, hint, seg, values};
  function show(i) {
   idx = i;
   setS(seg, '--i', String(Math.max(i, 0))); setA(seg, 'data-none', i < 0 || null);
   for (let k = 0; k < optEls.length; k++) setA(optEls[k], 'data-on', k === i || null);
   const text = i >= 0 ? o.opts[i][1] : o.unknown ? o.unknown(get()) : '—';
   if (stepVal) setT(stepVal, text);
   setA(input, 'aria-valuetext', text);
   c.updateHint();
  }
  c.updateHint = () => setT(hint, reason || (o.hint ? o.hint(idx >= 0 ? values[idx] : get()) : ''));
  // Selects option i (clamped): updates the input and display, then calls set with its value.
  function apply(i, e) { i = Math.max(0, Math.min(n - 1, i)); input.value = String(i); show(i); set(values[i], e); }
  // Better xCloud's 'input' does not bubble: listen on the input itself.
  input.addEventListener('input', e => { if (e.isTrusted === false) setNav('1'); apply(+input.value, e); });
  input.addEventListener('click', e => { if (e.isTrusted || input.disabled) return; setNav('1'); apply((idx + 1) % n, e); });
  optEls.forEach((el, i) => {
   el.addEventListener('pointerdown', e => e.preventDefault());
   el.addEventListener('click', e => { if (input.disabled) return; apply(i, e); input.focus({preventScroll: true}); });
  });
  arrows.forEach((el, k) => {
   el.addEventListener('pointerdown', e => e.preventDefault());
   el.addEventListener('click', e => { if (input.disabled) return; apply(Math.max(idx, 0) + (k ? 1 : -1), e); input.focus({preventScroll: true}); });
  });
  c.sync = () => { const i = values.indexOf(get()); input.value = String(Math.max(i, 0)); show(i); };
  c.setReason = r => { if (reason !== r) { reason = r; c.updateHint(); } };
  c.sync();
  controls.push(c);
  return c;
 }

 // SLIDER: a visible range that ignores raw pointer input; the wrapper tells a horizontal drag or a tap
 // from a vertical scroll, so scrolling the dialog never changes a value by accident.
 function slider(o) {
  const scale = o.scale, max = o.max, step = o.step;
  const input = rangeInput(o.key, 'slider', o.label, max, step, 'bxif-in bxif-range');
  const notch = num(o.notch) && o.notch > 0 ? h('span', {class: 'bxif-notch', 'aria-hidden': 'true', style: `--nf:${Math.min(1, o.notch * scale / max)}`}) : null;
  const ghost = o.ghost ? h('span', {class: 'bxif-ghost', 'aria-hidden': 'true', 'data-hide': '', style: '--nf:0'}) : null;
  const wrap = h('div', {class: 'bxif-slider', style: '--p:0'}, notch, ghost, input);
  const v1 = h('span', {class: 'bxif-v1'}), v2 = h('span', {class: 'bxif-v2', 'data-hide': ''});
  const val = h('div', {class: 'bxif-val', 'aria-hidden': 'true'}, v1, v2);
  const lab = labelCell(o.label, o.tag);
  const {row, hint} = makeRow(o.key, lab, wrap, {val});
  const c = {key: o.key, input, row, lab, hint, v2, ghost, scale};
  // Updates the slider's filled-track fraction (--p) from the input value.
  const fill = () => setS(wrap, '--p', String(+input.value / max));
  // Shows the formatted value s in the value cell and as aria-valuetext.
  function text(s) { const t = o.fmt(s); setT(v1, t); setA(input, 'aria-valuetext', t); }
  // Reads the input, converts it by scale to the setting value, shows and commits it.
  function fromInput(e) { fill(); const s = +input.value / scale; text(s); commit(o.key, s, e); }
  input.addEventListener('input', e => { if (e.isTrusted === false) setNav('1'); fromInput(e); });
  let g = null;
  // Thumb width in px from the --bxif-thumb CSS variable (18 if unset).
  const thumbPx = () => parseFloat(getComputedStyle(wrap).getPropertyValue('--bxif-thumb')) || 18;
  // Sets the value from pointer x within the track (thumb-centred), snapped to step; commits on change.
  function setAt(x, e) {
   const f = Math.min(1, Math.max(0, (x - g.r.left - g.th / 2) / Math.max(1, g.r.width - g.th)));
   const v = Math.round(f * max / step) * step;
   if (+input.value !== v) { input.value = String(v); fromInput(e); }
  }
  // Begins a drag: captures the pointer, focuses the input and jumps to the pointer position.
  function startDrag(e) { g.drag = true; try { wrap.setPointerCapture(e.pointerId); } catch {} input.focus({preventScroll: true}); setAt(e.clientX, e); }
  wrap.addEventListener('pointerdown', e => {
   if (input.disabled || e.button > 0) return;
   // One rect read per gesture.
   g = {id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, drag: false, dead: false, raf: 0, r: wrap.getBoundingClientRect(), th: thumbPx()};
   if (e.pointerType !== 'touch') { e.preventDefault(); startDrag(e); }
  });
  wrap.addEventListener('pointermove', e => {
   if (!g || e.pointerId !== g.id || g.dead) return;
   g.x = e.clientX;
   if (!g.drag) {
    const dx = Math.abs(e.clientX - g.x0), dy = Math.abs(e.clientY - g.y0);
    if (dy >= 6 && dy >= dx) { g.dead = true; return; }
    if (dx >= 6 && dx > dy) startDrag(e);
    return;
   }
   if (!g.raf) { const gg = g; gg.raf = requestAnimationFrame(() => { gg.raf = 0; if (g === gg) setAt(gg.x, null); }); }
  });
  wrap.addEventListener('pointerup', e => {
   if (!g || e.pointerId !== g.id) return;
   const gg = g; g = null;
   if (gg.raf) cancelAnimationFrame(gg.raf);
   if (gg.dead) return;
   const tap = Math.abs(e.clientX - gg.x0) < 6 && Math.abs(e.clientY - gg.y0) < 6;
   if (gg.drag || tap) { g = gg; setAt(e.clientX, e); g = null; if (!gg.drag) input.focus({preventScroll: true}); }
  });
  wrap.addEventListener('pointercancel', () => { if (g?.raf) cancelAnimationFrame(g.raf); g = null; });
  // A click listener makes Chromium's touch adjustment treat the track as a tap target of its own row.
  wrap.addEventListener('click', () => {});
  c.sync = () => { const s = settings[o.key]; input.value = String(Math.round(s * scale)); fill(); text(s); };
  c.sync();
  controls.push(c);
  return c;
 }

 // SWITCH: a range 0/1 laid over a pill; Right turns it on, Left off, A toggles.
 function toggle(o) {
  const input = rangeInput(o.key, 'switch', o.label, 1, 1);
  const pill = h('span', {class: 'bxif-sw-pill', 'aria-hidden': 'true'}, h('span', {class: 'bxif-sw-knob'}));
  const tx = h('span', {class: 'bxif-sw-tx', 'aria-hidden': 'true'});
  const sw = h('div', {class: 'bxif-sw'}, input, pill, tx);
  const lab = labelCell(o.label, o.tag || null, o.sub);
  const {row, hint} = makeRow(o.key, lab, sw);
  setT(hint, o.hint || '');
  const c = {key: o.key, input, row, lab, hint};
  // Shows the switch on/off state (input value, pill, text and aria-valuetext).
  function show(on) { input.value = on ? '1' : '0'; setA(sw, 'data-on', on || null); const v = t(on ? 'Ligado' : 'Desligado'); setT(tx, v); setA(input, 'aria-valuetext', v); }
  const set = (on, e) => { show(on); o.set(on, e); };
  input.addEventListener('input', e => { if (e.isTrusted === false) setNav('1'); set(input.value === '1', e); });
  input.addEventListener('click', e => { if (e.isTrusted) return; setNav('1'); set(input.value !== '1', e); });
  // A tap anywhere on the pill or its text toggles (Better xCloud's click targets the input itself).
  sw.addEventListener('pointerdown', e => { if (e.target !== input) e.preventDefault(); });
  sw.addEventListener('click', e => { if (e.target === input) return; set(input.value !== '1', e); input.focus({preventScroll: true}); });
  c.sync = () => show(!!o.get());
  c.sync();
  controls.push(c);
  return c;
 }
 // <button> with a label span (b._label); variant 'sm out' adds bxif-btn-sm bxif-btn-out.
 function button(text, variant, onClick) {
  const label = h('span', {text});
  const b = h('button', {type: 'button', class: 'bxif-btn' + (variant ? ' bxif-btn-' + variant.split(' ').join(' bxif-btn-') : '')}, label);
  b._label = label;
  b.addEventListener('click', e => { if (e.isTrusted === false) setNav('1'); onClick?.(e); });
  return b;
 }
 // Collapsible numbered panel section; open state is saved in ui.open, and opening runs s.update.
 function section(id, idx, title) {
  const sum = h('span', {class: 'bxif-sec-sum'});
  const head = h('button', {type: 'button', class: 'bxif-sec-head', 'aria-expanded': 'false', 'aria-controls': 'bxif-body-' + id},
   h('span', {class: 'bxif-sec-idx', text: idx}), h('span', {class: 'bxif-sec-title', text: title}), sum, h('i', {class: 'bxif-chev', 'aria-hidden': 'true'}));
  const body = h('div', {class: 'bxif-sec-body', id: 'bxif-body-' + id});
  const s = {id, head, body, sum, open: false, update: null, el: h('section', {class: 'bxif-sec', 'data-sec': id}, head, body)};
  s.setOpen = v => {
   s.open = v; setA(head, 'aria-expanded', String(v)); setA(s.el, 'data-open', v || null);
   if (ui.open[id] !== v) { ui.open[id] = v; saveUi(); }
   if (v && lastSnap && s.update) s.update(lastSnap);
  };
  head.addEventListener('click', e => { if (e.isTrusted === false) setNav('1'); s.setOpen(!s.open); });
  sections.push(s); heads.push(s);
  return s;
 }
 // Collapsible sub-block inside a section (e.g. "Como funciona"); its state is not saved.
 function subSection(id, title, content) {
  const body = h('div', {class: 'bxif-about', id: 'bxif-body-' + id, 'data-hide': ''}, ...content);
  const head = h('button', {type: 'button', class: 'bxif-sub-head', 'aria-expanded': 'false', 'aria-controls': 'bxif-body-' + id}, h('span', {text: title}), h('i', {class: 'bxif-chev', 'aria-hidden': 'true'}));
  const s = {head, open: false, setOpen(v) { s.open = v; setA(head, 'aria-expanded', String(v)); setA(body, 'data-hide', v ? null : ''); }};
  head.addEventListener('click', e => { if (e.isTrusted === false) setNav('1'); s.setOpen(!s.open); });
  heads.push(s);
  return h('div', {class: 'bxif-sub'}, head, body);
 }
 // Left/Right on a section header close/open it; on other buttons they do nothing (instead of
 // jumping to Better xCloud's tab bar). Ranges never get here: Better xCloud changes their value.
 function onSideKey(dir) {
  const a = doc.activeElement, s = heads.find(x => x.head === a);
  setNav('1');
  if (s) s.setOpen(dir === 2);
 }

 /* =============================== Panel content =============================== */
 const FLU = {off: 'Desligada', balanced: 'Equilibrada', max: 'Máxima', auto: 'Auto'};
 const CORNER = {'top-left': 'Superior esquerdo', 'top-right': 'Superior direito', 'bottom-left': 'Inferior esquerdo', 'bottom-right': 'Inferior direito'};
 const SMOOTH_STATE = {waiting: 'aguardando vídeo', unsupported: 'não suportado', requested: 'aceito', partial: 'parcial', error: 'falhou'};
 const WARN_HINT = {bitrate: 'Better xCloud › Stream: Bitrate máximo → Ilimitado.', resolution: 'Better xCloud › Stream: escolha 1080p.', loss: 'Prefira Wi-Fi 5 GHz ou cabo.',
  'neural-cut': 'Para voltar: Restaurar tratamento, ou Aliviar GPU = Nunca (a GPU pode não acompanhar).',
  'aa-cut': 'O corte vale até mudar a imagem: Religar mede de novo (a GPU pode não acompanhar), ou Aliviar GPU = Nunca.',
  'temporal-cut': 'O corte vale até mudar a imagem: Religar mede de novo (a GPU pode não acompanhar), ou Aliviar GPU = Nunca. Sem ela, o antialiasing roda no passe espacial.', 'neural-float': 'A rede precisa de EXT_color_buffer_float; deixe Reconstrução neural em 0 neste aparelho.'};
 const natural = api.presets?.natural?.values || {};

 // KPI cell for the live card: caption with grade dot, value + unit and a sub line.
 function kpi(name, cap) {
  const dot = h('i', {class: 'bxif-dot'}), dotWrap = h('span', {style: 'display:inline-flex'}, dot);
  const numEl = h('span'), unit = h('span', {class: 'bxif-unit'}), val = h('span', {class: 'bxif-kpi-val'}, numEl, unit), sub = h('span', {class: 'bxif-kpi-sub'});
  return {el: h('div', {class: 'bxif-kpi', 'data-bxif-out': name}, h('span', {class: 'bxif-kpi-cap'}, dotWrap, cap), val, sub), dotWrap, num: numEl, unit, val, sub};
 }

 // Builds the whole panel DOM once: header, warnings, live card and sections 01–05.
 function build() {
  const r = h('div', {class: 'bxif-panel', 'data-bx-restoration': VERSION, role: 'group', 'aria-label': t('Tratamento de imagem'), 'data-nav': '0', 'data-tier': tierNow()});
  r.nearby = {loop: dir => (dir === 2 || dir === 4) ? (onSideKey(dir), true) : false};
  // [A] header
  els.pillWord = h('span');
  els.pill = h('span', {class: 'bxif-pill', 'aria-live': 'polite', 'data-g': 'none'}, h('i', {class: 'bxif-dot'}), els.pillWord);
  r.append(h('div', {class: 'bxif-head'}, h('div', {class: 'bxif-title'}, h('span', {class: 'bxif-name', text: t('Tratamento de imagem')}), h('span', {class: 'bxif-ver', text: VERSION})), els.pill));
  // [B] warnings
  els.warns = h('div', {class: 'bxif-warns', 'data-bxif-out': 'warnings', 'data-hide': ''});
  els.warnText = new Map();
  els.warns.addEventListener('focusout', e => { if (!(e.relatedTarget && els.warns.contains(e.relatedTarget))) els.warnSig = null; });
  r.append(els.warns);
  // [C] live card
  els.k = {fps: kpi('kpi-fps', t('FPS no canvas')), pacing: kpi('kpi-pacing', t('Ritmo')), hitches: kpi('kpi-hitches', t('Travadas')), latency: kpi('kpi-latency', t('Atraso est.'))};
  els.spark = h('canvas', {'data-bxif-out': 'spark', 'aria-hidden': 'true'});
  els.sparkT = h('span', {class: 'bxif-spark-t'});
  els.meta = h('div', {class: 'bxif-meta', 'data-bxif-out': 'meta'});
  const hud = choice({key: 'hud', label: t('Indicadores no jogo'), opts: [['off', t('Desligado')], ['compact', t('Compacto')], ['full', t('Completo')]],
   hint: v => t(({off: 'Nada sobre o jogo.', compact: 'FPS, ritmo, travadas e latência num canto pequeno.', full: 'Fluidez, latência, rede e imagem.'})[v] || '')});
  els.corner = choice({key: 'hudPosition', label: t('Canto'), opts: Object.entries(CORNER).map(([k, v]) => [k, t(v)]), icon: v => h('span', {class: 'bxif-corner', 'data-c': v}),
   hint: v => (CORNER[v] ? t(CORNER[v]) + '. ' : '') + t('No celular, o modo Compacto usa a faixa preta lateral quando houver espaço.')});
  r.append(h('div', {class: 'bxif-live'},
   h('div', {class: 'bxif-kpis'}, els.k.fps.el, els.k.pacing.el, els.k.hitches.el, els.k.latency.el),
   h('div', {class: 'bxif-spark-cap', 'aria-hidden': 'true'}, h('span', {text: t('RITMO NA TELA')}), els.sparkT),
   h('div', {class: 'bxif-spark'}, els.spark), els.meta));
  // [D] 01 Fluidez
  const s1 = section('fluidez', '01', t('Fluidez'));
  els.verdictTx = h('span', {class: 'bxif-verdict-tx'});
  els.verdictBtn = button('', 'sm out', e => verdict.action?.(e));
  els.verdictBtn.tabIndex = -1; setA(els.verdictBtn, 'data-off', true);
  els.verdict = h('div', {class: 'bxif-verdict', 'data-bxif-out': 'verdict', 'data-g': 'none'}, h('i', {class: 'bxif-dot'}), els.verdictTx, els.verdictBtn);
  els.verdict.addEventListener('focusout', e => { if (!(e.relatedTarget && els.verdict.contains(e.relatedTarget))) verdict.dirty = true; });
  const flu = choice({key: 'fluidity', label: t('Fluidez'), opts: [['off', t('Desligada')], ['balanced', t('Equilibrada')], ['max', t('Máxima')], ['auto', 'Auto']], hint: v => t(({
   off: 'Exibe cada quadro assim que chega: menor latência; o ritmo segue a rede.',
   balanced: 'Exibe no ritmo do servidor e corrige a oscilação da rede e da decodificação. Acrescenta poucos ms de espera.',
   max: 'Ritmo fixo de 30/60 FPS; corrige também jogo/servidor irregular. Um pouco mais de espera.',
   auto: 'Usa a Equilibrada e passa sozinha para a Máxima quando o jogo/servidor fica irregular; volta quando estabiliza.'})[v] || '')});
  els.capture = choice({key: 'capture', label: t('Captura de quadros'), opts: [['video', t('Vídeo')], ['direct', t('Direta')]], hint: v => t(v === 'direct'
   ? 'Recebe cada quadro direto do decodificador: evita quadros pulados.' : 'Lê os quadros do elemento de vídeo (mais compatível).')});
  els.captureOut = out('capture'); els.capture.row.append(els.captureOut);
  const smoothHint = 'Pede ao navegador um alvo de buffer. Mais buffer deixa o ritmo mais regular, com mais latência. Não garante um atraso máximo.';
  els.smooth = choice({key: 'smoothing', label: t('Suavidade'), opts: [[0, 'Auto'], [17, '17 ms'], [33, '33 ms'], [50, '50 ms']], hint: v => (v === 0 ? t('O navegador decide.') + ' ' : '') + t(smoothHint)});
  els.smoothOut = out('smoothing'); els.smooth.row.append(els.smoothOut);
  els.pipe = {};
  // Pipeline cell (server/arrival/screen) with value and sub line, registered in els.pipe[k].
  const cell = (k, label) => { const v = h('span', {class: 'bxif-pipe-v'}), sub = h('span', {class: 'bxif-pipe-s'}); els.pipe[k] = {v, sub}; return h('div', {class: 'bxif-pipe-cell'}, h('span', {class: 'bxif-pipe-k', text: label}), v, sub); };
  els.pacingLine = h('div', {'data-bxif-out': 'pacing'}); els.fluLine = h('div', {'data-bxif-out': 'fluidity'});
  s1.body.append(els.verdict, flu.row, els.capture.row, els.smooth.row,
   h('div', {class: 'bxif-cap'}, t('Onde nasce a oscilação') + ' ', h('span', {style: 'text-transform:none', text: '· 2 s'})),
   h('div', {class: 'bxif-pipe', 'data-bxif-out': 'pipeline'}, cell('srv', t('SERVIDOR')), h('i', {class: 'bxif-pipe-arr'}), cell('arr', t('CHEGADA')), h('i', {class: 'bxif-pipe-arr'}), cell('scr', t('TELA'))),
   h('div', {class: 'bxif-lines'}, els.pacingLine, els.fluLine));
  s1.update = updateFluidez;
  // [E] 02 Nitidez e imagem
  const s2 = section('nitidez', '02', t('Nitidez e imagem'));
  els.chips = Object.entries(api.presets || {}).map(([k, p]) => {
   const b = button(t(p.label), null, () => { cancelPending(); api.applyPreset(k); syncAll(); afterCommit('preset'); });
   b.className = 'bxif-chip'; b.dataset.preset = k; setA(b, 'aria-pressed', 'false'); setA(b, 'aria-label', t('Perfil {0}', t(p.label)));
   b.addEventListener('focus', () => updatePreset(k)); b.addEventListener('blur', () => updatePreset(null));
   return b;
  });
  els.chipBox = h('div', {class: 'bxif-chips'}, ...els.chips);
  els.chipBox.nearby = {orientation: 'horizontal', focus: () => { (els.chips.find(b => b.getAttribute('aria-pressed') === 'true') || els.chips[0]).focus(); return true; }, loop: d => d === 2 || d === 4};
  els.presetPick = h('div', {class: 'bxif-val bxif-pick'});
  els.presetDesc = h('div', {class: 'bxif-desc'});
  els.presetLab = labelCell(t('Perfil'));
  const presetRow = h('div', {class: 'bxif-row bxif-stack bxif-has-val', 'data-bxif-row': 'preset'}, els.presetLab.el, h('div', {class: 'bxif-ctl'}, els.chipBox, els.presetDesc), els.presetPick);
  els.sharp = slider({key: 'sharpness', label: t('Nitidez'), max: 20, step: 1, scale: 2, notch: 3, fmt: s => s === 0 ? t('Desl.') : fmt(s, 1)});
  els.method = choice({key: 'sharpening', label: t('Método'), opts: [['usm', 'USM'], ['cas', 'CAS'], ['rcas', 'RCAS'], ['native', t('Nativo')]], hint: v => (({
   usm: t('Recomendado: contorno limpo.'), cas: 'AMD FidelityFX CAS.', rcas: 'AMD FidelityFX RCAS.', native: ['cas', 'usm'].includes(api.nativePref('video.processing')) ? t('Segue o Processamento do menu do Better xCloud (CAS/USM).')
    : t('Sem menu do Better xCloud neste site: aplica o processamento salvo ({0}; CAS por padrão).', settings.processing === 'usm' ? 'USM' : 'CAS')})[v] || '') + ' ' + t('Vale também para a referência Só nitidez.')});
  // Spec 3 item 5: SGSR 1 replaces EASU + sharpening with one pass when the output is larger than the stream.
  els.scaler = choice({key: 'scaler', label: t('Escalador/nitidez'), opts: [['easu', t('EASU + nitidez')], ['sgsr', t('SGSR (menos GPU)')]], hint: v => t(({
   easu: 'Atual: FSR 1 EASU amplia e o Método aplica a nitidez.', sgsr: 'Snapdragon GSR 1 amplia e dá nitidez numa passada só: menos GPU, um pouco menos de detalhe. Substitui o Método só quando a saída é maior que o stream; em saída nativa fica a nitidez atual.'})[v] || '')});
  els.output = choice({key: 'output', label: t('Resolução de saída'), opts: [['auto', 'Auto'], ['native', t('Nativa')], ['1440', '2K'], ['2160', '4K']], unknown: v => v + 'p', hint: v => t(({
   auto: 'Renderiza na altura real do vídeo na tela (FSR + nitidez no tamanho final). Em HDMI 1080p fica nativa.', native: 'Mantém a resolução do stream.',
   1440: 'Só para telas 1440p ou maiores; acima da tela só custa GPU.', 2160: 'Só para telas 4K; custo alto de GPU.'})[v] || 'Valor salvo fora das opções; escolha uma para substituí-lo.')});
  els.outputOut = out('output'); els.output.row.append(els.outputOut);
  els.adaptive = toggle({key: 'adaptive', label: t('Adaptar à compressão'), get: () => settingValue('adaptive'), set: (v, e) => commit('adaptive', v, e),
   hint: t('Ajusta limpeza, degradês e detalhe à compressão (QP) do stream, devagar, sem pulsar.')});
  els.qpPos = h('span', {class: 'bxif-meter-pos', 'data-hide': ''}, h('i', {class: 'bxif-meter-tick'}));
  els.qp = h('div', {class: 'bxif-x', 'data-bxif-out': 'qp'}, h('div', {class: 'bxif-qp-track'}, h('span', {class: 'bxif-meter-clip'}, els.qpPos)), h('div', {class: 'bxif-qp-cap'}, h('span', {text: t('20 limpo')}), h('span', {text: '28'}), h('span', {text: t('36 forte')})));
  els.adaptiveOut = out('adaptive');
  els.adaptive.row.append(els.qp, els.adaptiveOut);
  els.mode = choice({key: 'mode', label: t('Comparação'), opts: [['original', t('Original')], ['cas', t('Só nitidez')], ['filtered', t('Tratada')]], hint: v => t(({
   original: 'Vídeo puro, sem tratamento.', cas: 'Referência: só a nitidez, sem limpeza.', filtered: 'Tratamento completo (use esta para jogar).'})[v] || '') + ' ' + t('Com o jogo aberto, compare ao vivo à esquerda do menu.')});
  s2.body.append(presetRow, els.sharp.row, els.method.row, els.scaler.row, els.output.row, els.adaptive.row, els.mode.row);
  s2.update = updateNitidez;
  // [F] 03 Ajuste fino
  const s3 = section('ajuste', '03', t('Ajuste fino'));
  const TREAT_UI = [['Compressão', 'cleanup', 'Suaviza degraus de bloco em áreas lisas; não remove ringing nem mosquito. Pouco efeito acima de ~10 Mb/s.'],
   ['Degradês', 'deband', 'Suaviza faixas em céus e sombras; alto demais apaga textura e borra bordas suaves de baixo contraste.'],
   ['Cor nas bordas', 'chroma', 'Corrige cor borrada nas bordas (vídeo 4:2:0).'], ['Detalhe', 'detail', 'Realça as mesmas frequências finas que a Nitidez. Os perfis vão até 35%; excesso vira halo e cintilação.'],
   ['Estabilidade em movimento', 'temporal', 'Reduz cintilação entre quadros. Custa GPU.'], ['Antialiasing', 'antialias', 'Suaviza serrilhado; também suaviza textura.'],
   ['Reconstrução neural', 'neural', 'Rede treinada em streams H.264 limpa blocos antes da nitidez. +45% de GPU em sessão a 30 FPS na bancada do Poco; qualquer valor acima de 0 custa o mesmo.']];
  els.treat = {};
  for (const [label, key, hint] of TREAT_UI) {
   const c = els.treat[key] = slider({key, label: t(label), max: 100, step: 5, scale: 100, notch: natural[key], tag: key === 'neural' ? 'EXP' : null, ghost: ['cleanup', 'deband', 'detail'].includes(key), fmt: s => Math.round(s * 100) + '%'});
   setT(c.hint, t(hint));
   s3.body.append(c.row);
  }
  const spatial = choice({key: 'spatialMode', label: t('Limpeza espacial'), opts: [['selective', t('Seletiva')], ['legacy', t('Clássica')]], hint: () => t('Seletiva (v8) preserva textura; Clássica é a referência da v7.1.')});
  s3.body.append(spatial.row);
  s3.update = updateAjuste;
  // [G] 04 Desempenho e rede
  const s4 = section('desempenho', '04', t('Desempenho e rede'));
  const budgetOrder = 'desliga nesta ordem: estabilidade, saída, antialiasing, neural, degradês, limpeza, detalhe.';
  els.budget = choice({key: 'gpuBudget', label: t('Aliviar GPU acima de'), opts: [[3, '3 ms'], [6, '6 ms'], [10, '10 ms'], [0, t('Nunca')]], hint: v => v !== 0 && status.measurement === 'cadence' && api.active
   ? t('Sem cronômetro de GPU neste navegador, 3, 6 e 10 ms se comportam igual: a redução segue a cadência (quadros na tela × recebidos) e só Nunca a desliga. Quando reduz, {0}', t(budgetOrder))
   : t(({3: 'Corta etapas cedo; prioriza a fluidez.', 6: 'Equilíbrio padrão.', 10: 'Mantém mais etapas; risco de queda de quadros.', 0: 'Nunca reduz o tratamento automaticamente.'})[v] || '') + ' ' + t('Acima do limite (p95) {0}', t(budgetOrder))});
  const budget = els.budget;
  els.gpuText = h('b'); els.gpuFill = h('i', {class: 'bxif-meter-fill'}); els.gpuTick = h('span', {class: 'bxif-meter-pos'}, h('i', {class: 'bxif-meter-tick'}));
  els.gpuMeter = h('div', {class: 'bxif-meter bxif-x'}, els.gpuFill, h('span', {class: 'bxif-meter-clip'}, els.gpuTick));
  els.gpuNote = h('div', {class: 'bxif-out', 'data-hide': ''}); els.adaptation = h('div', {class: 'bxif-out', 'data-bxif-out': 'adaptation'});
  els.gpu = h('div', {class: 'bxif-row bxif-stack', 'data-bxif-out': 'gpu'},
   h('div', {class: 'bxif-total bxif-x', style: 'margin-top:0'}, els.gpuCap = h('span', {text: t('Tratamento (GPU p95)')}), els.gpuText), els.gpuMeter, els.gpuNote, els.adaptation);
  els.latTotal = h('b'); els.latBar = h('div', {class: 'bxif-stackbar'}, h('span'), h('span'), h('span'), h('span'), h('span'));
  // Latency legend entry: colour swatch, label and value span.
  const legend = key => { const v = h('span'); return {row: h('div', null, h('i', {class: 'bxif-sw-i'}), h('span', {text: key + ' '}), v), v}; };
  els.leg = [legend(t('Rede (RTT)')), legend(t('Buffer')), legend(t('Decodificação')), legend(t('Tratamento')), legend(t('Espera da Fluidez'))];
  els.latency = h('div', {class: 'bxif-row bxif-stack', 'data-bxif-out': 'latency'},
   h('div', {class: 'bxif-total bxif-x', style: 'margin-top:0'}, h('span', {text: t('Atraso estimado do vídeo')}), els.latTotal), h('div', {class: 'bxif-x', style: 'margin-top:0'}, els.latBar),
   h('div', {class: 'bxif-legend bxif-x'}, ...els.leg.map(x => x.row)), h('div', {class: 'bxif-foot bxif-x', text: t('Soma de médias e percentis de trechos diferentes, que podem se sobrepor: uma estimativa, não uma medida. Não é o atraso do controle à tela (não inclui controle, jogo, compositor nem tela).')}));
  els.stream = h('div', {'data-bxif-out': 'stream'}); els.decoder = h('div', {'data-bxif-out': 'decoder'}); els.quality = h('div', {'data-bxif-out': 'quality'}); els.drops = h('div', {'data-bxif-out': 'drops'});
  // Spec 3 item 11 (docs/medicoes/spec3/*item11*): on the Vostro at 30 FPS, display p95 50 → 34 ms and
  // about −0.5 ms of GPU per frame; at 60 FPS the frames shown fell from 58-59 to 44 FPS. On the Poco F7
  // no gain. Tearing was not evaluated. The attribute is fixed when the canvas is created.
  els.desync = toggle({key: 'desynchronized', label: t('Baixa latência (desynchronized)'), tag: 'EXP', get: () => settingValue('desynchronized'), set: (v, e) => commit('desynchronized', v, e),
   hint: t('Só para PC em jogos a 30 FPS: ritmo mais estável. A 60 FPS mostrou menos quadros (44 em vez de 58) e no celular não ganhou. Pode causar tearing (imagem rasgada). Vale na próxima sessão.')});
  els.desyncOut = out('desynchronized'); els.desync.row.append(els.desyncOut);
  // Spec 4 (docs/spec4-webgpu.md): WebGPU renderer with the same filters; Auto stays on WebGL2 until WebGPU
  // has met both acceptance criteria on that GPU. A failure falls back to WebGL2 without a reload.
  els.renderer = choice({key: 'renderer', label: t('Renderizador'), tag: 'EXP', opts: [['auto', 'Auto'], ['webgl2', 'WebGL2'], ['webgpu', 'WebGPU']], hint: v => t(({
   auto: 'Escolhe o WebGL2, salvo numa GPU em que o WebGPU já foi medido com imagem igual e custo igual ou menor.', webgl2: 'O renderizador de sempre.',
   webgpu: 'Mesmos filtros em WebGPU, temporal incluído: lê o quadro sem cópia e mede a GPU com timestamp. A Reconstrução neural continua no WebGL2. Se falhar, volta ao WebGL2 sem recarregar.'})[v] || '')});
  els.rendererOut = out('renderer'); els.renderer.row.append(els.rendererOut);
  // play.xbox.com only (src/play/prelude.js, docs/play-xbox-com.md): what the play request asks of the server and the
  // decoding time the site reports to it. Both are read when a game starts.
  const streamRows = [];
  if (typeof BxPlayStream !== 'undefined') {
   els.streamRes = choice({key: 'streamResolution', label: t('Resolução do stream'), opts: [['auto', 'Auto'], ['1080p', '1080p'], ['1080p-hq', '1080p HQ'], ['1440p', '1440p']], hint: v => t(({
    auto: 'O que o site pede: neste celular costuma ser 720p (H.264 Baseline).', '1080p': 'Declara Windows e tela 1920×1080 ao servidor, como o Better xCloud: 1080p H.264 Main. Mais decodificação e latência no celular.',
    '1080p-hq': 'Declara Tizen (TV), como o 1080p (HQ) do Better xCloud. Não medido neste site.',
    '1440p': 'Experimental: declara TV (Tizen) com tela 2560×1440 e pede 1440p ao servidor, que decide o que envia. Confira a resolução recebida no HUD.'})[v] || '') + ' ' + t('Vale no próximo jogo: saia e entre de novo.')});
   els.preventDrops = toggle({key: 'preventDrops', label: t('Impedir queda de resolução'), get: () => settingValue('preventDrops'), set: (v, e) => commit('preventDrops', v, e),
    hint: t('O site informa ao servidor o tempo de decodificação do aparelho; com ~21 ms (Poco F7) o servidor derruba o 1080p para 720p em ~15 s. Ligado, o site informa no máximo 8 ms; a telemetria do painel continua mostrando o tempo real. Se o vídeo atrasar ou travar, desligue. Vale no próximo jogo.')});
   streamRows.push(els.streamRes.row, els.preventDrops.row);
  }
  s4.body.append(...streamRows, budget.row, els.renderer.row, els.desync.row, els.gpu,els.latency, h('div', {class: 'bxif-lines', style: 'margin-top:4px'}, els.stream, els.decoder, els.quality, els.drops));
  s4.update = updateDesempenho;
  // [H] 05 Ferramentas
  const s5 = section('ferramentas', '05', t('Indicadores e ferramentas'));
  els.diag = toggle({key: 'diagnostic', label: t('Diagnóstico'), sub: t('Colorir imagem'), get: () => api.diagnostic, set: v => { api.diagnostic = v; if (lastSnap) { updateHeader(); updateSummaries(lastSnap); } },
   hint: t('Colore a imagem para confirmar que o tratamento está rodando. Não é salvo.')});
  els.measureStart = button(t('Iniciar medição'), 'primary');
  els.measureExport = button(t('Encerrar e exportar medição'));
  els.measureLine = h('div', {class: 'bxif-val bxif-status', 'data-bxif-out': 'measure'});
  els.measureMsg = 'Pronta'; els.measureAt = 0;
  // Awaitable handlers (the harness awaits .onclick()); disabled only while running and unfocused.
  const busy = async (b, fn) => {
   if (b._busy) return;
   b._busy = true; const lock = doc.activeElement !== b; if (lock) b.disabled = true;
   try { await fn(); } finally { b._busy = false; if (lock) b.disabled = false; updateMeasure(); if (lastSnap) updateSummaries(lastSnap); }
  };
  els.measureStart.onclick = () => busy(els.measureStart, async () => {
   if (await api.startMeasurement()) { els.measureAt = Date.now(); els.measureMsg = ''; } else els.measureMsg = 'Sem tratamento ativo para medir';
  });
  els.measureExport.onclick = () => busy(els.measureExport, async () => {
   const report = await api.exportMeasurement(); els.measureMsg = !report ? 'Nenhuma medição em andamento' : report.saved ? 'Medição exportada' : 'Medição sem quadros tratados: nada exportado'; els.measureAt = 0;
  });
  const measureRow = h('div', {class: 'bxif-row bxif-stack bxif-has-val', 'data-bxif-row': 'measure'}, labelCell(t('Medição')).el, h('div', {class: 'bxif-ctl bxif-btns'}, els.measureStart, els.measureExport), els.measureLine,
   h('div', {class: 'bxif-hint', text: t('Grava tempos de GPU e ritmo; exporta um JSON. Não mede a latência do controle.')}));
  els.copyBox = h('textarea', {class: 'bxif-copy', readonly: '', rows: '6', tabIndex: -1, 'data-hide': '', 'aria-label': t('Configuração')});
  els.copy = button(t('Copiar configuração'), null, async () => {
   const text = api.configText(); els.copyBox.value = text;
   if (await api.copyText(text)) flashLabel(els.copy, t('Configuração copiada'), t('Copiar configuração'));
   else { setT(els.copy._label, t('Copie o texto abaixo')); setA(els.copyBox, 'data-hide', null); els.copyBox.select(); }
  });
  els.reset = button(t('Restaurar tratamento'), 'danger', onReset);
  els.reset.append(h('i', {class: 'bxif-count', 'aria-hidden': 'true'}));
  const toolRow = h('div', {class: 'bxif-row bxif-stack', 'data-bxif-row': 'tools'}, labelCell(t('Configuração')).el, h('div', {class: 'bxif-ctl bxif-btns'}, els.copy, els.copyBox, els.reset),
   h('div', {class: 'bxif-hint', text: t('Volta o tratamento ao padrão medido. Os indicadores no jogo não mudam.')}));
  const about = subSection('como', t('Como funciona'), [
   'Saída Auto: renderiza na altura real do vídeo na tela; em celulares usa FSR e aplica a nitidez no tamanho final; em HDMI 1080p fica nativa.',
   'Fluidez: processa cada quadro ao chegar e o exibe num relógio constante. Equilibrada segue o servidor; Máxima impõe 30/60 fixo.',
   'Captura direta: recebe os quadros do decodificador sem passar pelo elemento de vídeo, que mostra no máximo um quadro por atualização da tela.',
   'Suavidade: pede um alvo de buffer ao navegador, que pode ajustá-lo; mais regularidade com mais latência, sem atraso máximo garantido.',
   'Reconstrução neural (experimental): limpa blocos antes da nitidez; +45% de GPU em sessão a 30 FPS (bancada do Poco), com qualquer valor acima de 0. Degradês altos e Antialiasing suavizam textura.',
   'v9: padrões medidos em streams H.264 tipo xCloud. Tudo fica salvo para todos os jogos.'].map(x => h('p', {text: t(x)})));
  s5.body.append(hud.row, els.corner.row, els.diag.row, measureRow, toolRow, about);
  s5.update = updateMeasure;
  for (const s of sections) { r.append(s.el); s.setOpen(!!ui.open[s.id]); }
  r.append(h('div', {class: 'bxif-foot-line', text: t('Salvo para todos os jogos · Tratamento de imagem {0}', VERSION)}));
  r.addEventListener('focusout', e => runDeferred(e.relatedTarget));
  // Held D-pad presses never set html[data-active-input]: any focus not caused by a pointer shows the ring.
  // Chromium's focus scroll ignores scroll-margin, so a control landing under the sticky selector is
  // scrolled again with block:'start', which honours it (after Better xCloud's focus(), same task).
  r.addEventListener('focusin', e => {
   if (performance.now() - lastPointer > 400) setNav('1');
   const t = e.target;
   queueMicrotask(() => {
    const sel = els.sticky;
    if (doc.activeElement !== t || !sel?.isConnected) return;
    const box = (t.closest('.bxif-seg,.bxif-slider,.bxif-sw,.bxif-chips') || t).getBoundingClientRect();
    if (box.top < sel.getBoundingClientRect().bottom + 8) t.scrollIntoView({block: 'start'});
   });
  });
  return r;
 }

 /* ------------------------------ transient labels ------------------------------ */
 const flashes = new Set();
 // Shows text on button b for ms, then restores back.
 function flashLabel(b, text, back, ms = 2000) {
  setT(b._label, text);
  clearTimeout(b._flash); flashes.add(b);
  b._flash = setTimeout(() => { flashes.delete(b); b._flash = 0; setT(b._label, back); }, ms);
 }
 let resetTimer = 0;
 // Cancels the armed "Restaurar tratamento" confirmation and restores the button label.
 function disarm() { clearTimeout(resetTimer); resetTimer = 0; setA(els.reset, 'data-armed', null); setA(els.reset.lastChild, 'data-run', null); setT(els.reset._label, t('Restaurar tratamento')); }
 // Two presses within 4 s; focus stays on the button.
 function onReset() {
  if (!resetTimer) {
   if (els.reset._flash) { clearTimeout(els.reset._flash); flashes.delete(els.reset); els.reset._flash = 0; }
   setT(els.reset._label, t('Confirmar restauração')); setA(els.reset, 'data-armed', true);
   requestAnimationFrame(() => { if (resetTimer) setA(els.reset.lastChild, 'data-run', true); });
   resetTimer = setTimeout(disarm, 4000);
   return;
  }
  disarm();
  cancelPending();
  api.reset(); syncAll(); afterCommit('reset');
  flashLabel(els.reset, t('Tratamento restaurado'), t('Restaurar tratamento'));
 }

 /* =============================== Updates =============================== */
 function updateDependents() {
  const fl = settingValue('fluidity'), direct = api.directSupported();
  setDisabled(els.capture, fl === 'off' || !direct);
  els.capture.setReason(fl === 'off' ? t('Disponível com a Fluidez ligada.') : !direct ? t('Este navegador não permite a captura direta.') : '');
  setHidden(els.corner.row, settingValue('hud') === 'off');
  els.mode.lab.setTag(settings.mode !== 'filtered' ? t('Comparando') : '', 'ok');
  setT(els.sharp.hint, t('0 desliga. 2–3 é o ponto medido; acima de 4 aumenta a cintilação em movimento.') + (settingValue('scaler') === 'sgsr' ? ' ' + t('Com SGSR, define a força dele (2 → 1,0).') : ''));
  const o = settingValue('output');
  setT(els.output.lab.tx, t('Resolução de saída') + (['auto', 'native', '1440', '2160'].includes(o) ? '' : ` (${o}p)`));
  setA(els.qp, 'data-hide', settingValue('adaptive') ? null : '');
  updateDesync();
  updateRenderer();
  updatePreset();
 }
 // Which renderer draws now, and why when it is not the one chosen.
 function updateRenderer() {
  const r = status.renderer; if (!r) return;
  const name = r.active === 'webgpu' ? 'WebGPU' : 'WebGL2', parts = [];
  if (r.state === 'starting') parts.push([t('Preparando o WebGPU…'), 'lab']);
  else if (status.mode !== 'waiting') parts.push([t('Ativo: {0}', name + (r.active === 'webgpu' && r.adapter ? ' (' + [r.adapter.vendor, r.adapter.architecture].filter(Boolean).join(' ') + ')' : '')), r.state === 'fallback' ? 'ok' : 'good']);
  if (r.reason && r.state !== 'starting') parts.push([r.reason, r.state === 'fallback' ? 'ok' : 'lab']);
  setParts(els.rendererOut, parts);
 }
 // The canvas keeps the attribute it was created with: a change shows as pending until the next session.
 function updateDesync() {
  const want = !!settingValue('desynchronized'), now = status.desynchronized;
  if (now === null || now === undefined) setParts(els.desyncOut, want ? [[t('Aplicado ao abrir o próximo jogo.'), 'lab']] : []);
  else if (now === want) setParts(els.desyncOut, want ? [[t('Ativo nesta sessão'), 'good']] : []);
  else setParts(els.desyncOut, [[t(want ? 'Liga na próxima sessão (reabra o jogo ou recarregue).' : 'Desliga na próxima sessão (reabra o jogo ou recarregue).'), 'lab']]);
 }
 // Marks the active preset chip and shows its name/description (a focused chip's description wins).
 function updatePreset(focused) {
  if (focused !== undefined) els.chipFocus = focused;
  const active = api.preset(), p = api.presets[active];
  for (const b of els.chips) setA(b, 'aria-pressed', String(b.dataset.preset === active));
  setT(els.presetPick, p ? t(p.label) : '');
  els.presetLab.setTag(p ? '' : t('Personalizado'));
  const f = els.chipFocus && api.presets[els.chipFocus];
  setT(els.presetDesc, t(f ? f.description : p ? p.description : 'Valores ajustados à mão. Escolha um perfil para voltar a um ponto medido.'));
 }
 // Updates the header pill with the current state word and grade.
 function updateHeader() { const w = stateWord(); setT(els.pillWord, t(w.word)); setA(els.pill, 'data-g', w.grade); }
 // Errors first, then warnings with a fix one press away (they must never hide behind "+N"), then the
 // rest. The block is rebuilt only when the set of warnings changes; texts (e.g. the loss %) update in place.
 const ACTIONABLE = new Set(['output', 'renderer']);
 // Sort rank for warnings: errors, then actionable ones, then warn, then info.
 const warnRank = w => w.level === 'error' ? 4 : ACTIONABLE.has(w.key) ? 3 : w.level === 'warn' ? 2 : 1;
 // Moves focus to Better xCloud's renderer setting (video.player.type) next to the panel.
 function focusRenderer() {
  const row = root?.parentElement && [...root.parentElement.children].find(e => e.prefKey === 'video.player.type');
  if (!row) return;
  // Controller-friendly selects (Android app) hide the native <select>; Better xCloud points nearby.focus at its '>' button.
  const wrap = row.querySelector('.bx-select'), visible = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.x >= 0 || r.y >= 0); };
  const t = wrap?.nearby?.focus instanceof HTMLElement ? wrap.nearby.focus : [...row.querySelectorAll('*')].find(e => e.tabIndex >= 0 && !e.disabled && visible(e));
  t?.focus();
 }
 // Renders the warnings block (top 3 unless expanded) with fix buttons; force rebuilds even while focused.
 function updateWarnings(force) {
  const list = (status.warnings || []).slice().sort((a, b) => warnRank(b) - warnRank(a));
  const shown = els.warnsAll ? list : list.slice(0, 3);
  const sig = shown.map(w => w.key + ':' + w.level).join('|') + '|' + list.length + '|' + !!els.warnsAll;
  if (sig === els.warnSig) { for (const w of shown) { const t = els.warnText.get(w.key); if (t) setT(t, w.text); } return; }
  if (!force && els.warns.contains(doc.activeElement)) return;
  els.warnSig = sig; els.warnText = new Map();
  els.warns.textContent = ''; els.warnMore = null;
  setA(els.warns, 'data-hide', list.length ? null : '');
  for (const w of shown) {
   const text = h('span', {class: 'bxif-warn-text', text: w.text}); els.warnText.set(w.key, text);
   const tx = h('div', {class: 'bxif-warn-tx'}, text, WARN_HINT[w.key] ? h('span', {class: 'bxif-warn-hint', text: t(WARN_HINT[w.key])}) : null);
   let action = null;
   if (w.key === 'output') action = button(t('Usar Auto'), 'sm', e => { commit('output', 'auto', e); syncAll(); });
   if (w.key === 'renderer') action = button(t('Ir para Renderizador'), 'sm', focusRenderer);
   // Audit C02: an explicit way back from the automatic reduction, without changing the settings.
   if (w.key === 'aa-cut' || w.key === 'temporal-cut' || w.key === 'neural-cut') action = button(t('Religar'), 'sm', () => { api.restoreBudget?.(); updateWarnings(true); });
   els.warns.append(h('div', {class: 'bxif-warn', 'data-level': w.level}, h('i', {class: 'bxif-badge', 'data-c': w.level === 'info' ? 'i' : '!', 'aria-hidden': 'true'}), tx, action));
  }
  if (list.length > 3) {
   const rest = list.length - 3;
   els.warnMore = button(els.warnsAll ? t('Mostrar menos') : rest === 1 ? t('Mostrar +1 aviso') : t('Mostrar +{0} avisos', rest), null, () => {
    els.warnsAll = !els.warnsAll; updateWarnings(true); els.warnMore?.focus({preventScroll: true});
   });
   els.warnMore.className = 'bxif-warn-more';
   els.warns.append(els.warnMore);
  }
 }
 // Parses status.resolution "w×h → ow×oh" into {w, h, ow, oh}, or null.
 function parseRes() { const m = /(\d+)\s*×\s*(\d+)\s*→\s*(\d+)\s*×\s*(\d+)/.exec(status.resolution || ''); return m ? {w: +m[1], h: +m[2], ow: +m[3], oh: +m[4]} : null; }
 const DEC_SHORT = {hardware: 'HW', software: 'CPU'};
 // Appends graded stream parts (codec, decoder, bitrate, QP, loss) to parts, separated by ' · '.
 function netParts(s, parts) {
  const n = s.net;
  if (!n) return;
  // Adds a ' · ' separator when parts is not empty.
  const sep = () => { if (parts.length) parts.push([' · ', 'dim']); };
  if (n.codec) { sep(); parts.push([n.codec, null]); }
  if (DEC_SHORT[n.decoder]) { sep(); parts.push([DEC_SHORT[n.decoder], G('dec-kind', s.gDecoder)]); }
  if (num(n.bitrateMbps)) { sep(); parts.push([fmt(n.bitrateMbps, 1) + ' Mb/s', G('bitrate', s.gBitrate)]); }
  if (num(s.qp)) { sep(); parts.push(['QP ' + fmtInt(s.qp), G('qp', s.gQp)]); }
  if (num(n.lossPct)) { sep(); parts.push([t('perda {0}%', fmt(n.lossPct, 1)), G('loss', s.gLoss)]); }
 }
 // Updates the live card: four KPIs, the interval sparkline and the resolution/stream meta line.
 function updateLive(s) {
  const k = els.k, on = s.on, p = s.p;
  // Sets one KPI: value, unit, grade colour and sub line parts.
  const kp = (t, value, unit, g, subParts) => { setT(t.num, value); setT(t.unit, unit); setA(t.val, 'data-g', g); setA(t.dotWrap, 'data-g', g); setParts(t.sub, subParts); };
  kp(k.fps, on ? fmtInt(s.fps) : '—', '', on ? G('fps', s.gFps) : 'none', [[t('{0} FPS tratados', on ? fmtInt(status.fpsTreated) : '—'), null]]);
  kp(k.pacing, on && p ? '±' + fmt(p.deviationMs, 1) : '—', on && p ? 'ms' : '', on && p ? G('dev', s.gDev) : 'none', [['p95 ', null], [on && p ? fmtMs(p.p95Ms) : '—', on && p ? G('p95', s.gP95) : 'none']]);
  kp(k.hitches, on && p ? String(p.hitches) : '—', '', on && p ? G('hit', s.gHit) : 'none',
   s.missed === null && s.direct ? [[t('captura direta'), 'good']] : [[t('pulados') + ' ', null], [s.missed === null ? '—' : String(s.missed), G('miss', s.gMiss)]]);
  kp(k.latency, s.lat.total === null ? '—' : '≈' + fmtInt(s.lat.total), s.lat.total === null ? '' : 'ms', G('total', s.gTotal), [[t('rede') + ' ', null], [fmtMs(s.lat.rtt), G('rtt', s.gRtt)]]);
  drawSparkline(els.spark, status.intervals, {count: 240, T: s.T, dim: !on});
  setT(els.sparkT, fmt(s.T, 1) + ' ms');
  const parts = [];
  setA(els.meta, 'data-idle', !on && status.mode !== 'error' || null);
  if (status.mode === 'error') parts.push([t('Erro: {0}', status.error || t('falha no tratamento')), 'bad']);
  else if (!on) { parts.push([t(api.playHost ? 'Sem quadros recentes do tratamento. Entre num jogo: a imagem é filtrada assim que o stream começa.' : 'Sem quadros recentes do tratamento. Selecione WebGL2 durante o jogo para filtrar a imagem.'), 'lab']); netParts(s, parts); if (parts[1]) parts.splice(1, 1); }
  else {
   const r = parseRes();
   if (r) parts.push([r.h + 'p', s.net?.height ? G('height', s.gHeight) : null], [' → ', 'dim'], [r.oh + 'p', null]);
   netParts(s, parts);
  }
  setParts(els.meta, parts);
 }
 // True when the compression adaptation is on, the mode is Tratada and it has a status.
 const adaptiveApplying = () => settings.adaptive && settings.mode === 'filtered' && !!status.adaptive;
 // Elapsed measurement time as mm:ss, or '' when no measurement is running.
 function clock() { if (!els.measureAt) return ''; const t = Math.floor((Date.now() - els.measureAt) / 1000); return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); }
 // Updates the one-line summary in each of the five section headers.
 function updateSummaries(s) {
  const [s1, s2, s3, s4, s5] = sections;
  const fl = settingValue('fluidity'), p = s.p;
  const fParts = [[t(FLU[fl] || '') + (fl === 'auto' && s.fl ? ' (' + t(FLU[s.fl.mode] || '') + ')' : ''), null]];
  if (s.on && p) { fParts.push([' · ±' + fmt(p.deviationMs, 1) + ' ms', null]); if (p.hitches > 0) fParts.push([' · ' + t('{0} trav.', p.hitches), null]); }
  setParts(s1.sum, fParts); setA(s1.sum, 'data-g', s.on && p ? worst(G('dev', s.gDev), G('hit', s.gHit)) : null);
  const preset = api.presets[api.preset()];
  if (settings.mode !== 'filtered') { setParts(s2.sum, [[t('Comparando: {0}', t(settings.mode === 'cas' ? 'Só nitidez' : 'Original')), null]]); setA(s2.sum, 'data-g', 'ok'); }
  else { setParts(s2.sum, [[t(preset ? preset.label : 'Personalizado') + ' · ' + t('Nitidez {0}', fmt(settings.sharpness, 1)) + (settings.scaler === 'sgsr' ? ' · SGSR' : ''), null]]); setA(s2.sum, 'data-g', null); }
  const active = TREAT.filter(k => settings[k] > 0).length;
  setParts(s3.sum, [[t('{0} de 7 ativos', active) + (adaptiveApplying() ? ' · ' + t('adaptado') : ''), null]]);
  setParts(s4.sum, [['GPU ', null], [s.gpuShow === null ? '—' : (s.gpu === null ? '≈' : '') + fmtMs(s.gpuShow) + ' ms', G(s.gpu !== null ? 'gpu' : 'gpu-est', s.gGpuShow)], [' · Lat. ', null], [s.lat.total === null ? '—' : fmtInt(s.lat.total) + ' ms', G('total', s.gTotal)]]);
  if (api.measuring) { setParts(s5.sum, [[t('Medindo {0}', clock() || '…'), null]]); setA(s5.sum, 'data-g', 'ok'); }
  else if (api.diagnostic) { setParts(s5.sum, [[t('Diagnóstico ligado'), null]]); setA(s5.sum, 'data-g', 'info'); }
  else { setParts(s5.sum, [[t('Indicadores: {0}', t({off: 'desligados', compact: 'Compacto', full: 'Completo'}[settings.hud] || '')), null]]); setA(s5.sum, 'data-g', null); }
 }
 // Updates section 01: capture and buffer lines, refresh rate, the oscillation pipeline and pacing lines.
 function updateFluidez(s) {
  const fl = settingValue('fluidity'), cap = s.cap, n = s.net;
  if (fl === 'off') setParts(els.captureOut, []);
  else if (cap.active) setParts(els.captureOut, [[t('Captura direta · {0} quadros', fmtThousands(cap.frames)), 'good']]);
  else if (settingValue('capture') === 'direct' && cap.reason) setParts(els.captureOut, [[cap.reason, cap.ended ? 'lab' : 'ok']]);
  else if (settingValue('capture') === 'direct') setParts(els.captureOut, [[t('Captura direta: aguardando o vídeo'), 'lab']]);
  else setParts(els.captureOut, [[t('Captura pelo vídeo'), 'lab']]);
  setA(els.captureOut, 'data-hide', fl === 'off' || null);
  const sm = status.smoothing, req = sm ? sm.requestedMs : settings.smoothing;
  setParts(els.smoothOut, [[t('Buffer: {0} · medido', req ? t('alvo {0} ms', req) + (sm && SMOOTH_STATE[sm.state] ? ' (' + t(SMOOTH_STATE[sm.state]) + ')' : '') : t('automático')) + ' ', 'lab'],
   [n && num(n.bufferMs) ? fmtMs(n.bufferMs) + ' ms' : '—', G('buf', s.gBuf)]]);
  if (els.refresh) {
   const R = refreshNow(), parts = [[R > 0 ? t('Fixada em {0} Hz pelo app', R) : t('O sistema decide a taxa'), 'lab']];
   if (R > 0 && R % s.N) parts.push([' · ' + t('não é múltiplo de {0} FPS', s.N), 'ok']);
   setParts(els.refreshOut, parts);
   if (!els.refresh.row.contains(doc.activeElement)) els.refresh.sync();
  }
  const o = s.o, cellSet = (c, st, sub, key, g) => { setT(c.v, st ? '±' + fmt(st.deviationMs, 1) : '—'); setA(c.v, 'data-g', st ? G(key, g) : 'none'); setT(c.sub, sub); };
  cellSet(els.pipe.srv, o?.server, o?.server ? fmt(o.server.meanMs, 1) + ' ms' : '—', 'srv', s.gSrv);
  cellSet(els.pipe.arr, o?.arrival, o?.arrival ? fmt(o.arrival.meanMs, 1) + ' ms' : '—', 'arr', s.gArr);
  cellSet(els.pipe.scr, s.p, s.p ? 'p95 ' + fmtMs(s.p.p95Ms) : '—', 'dev', s.gDev);
  const p = s.p, pacing = [[t('Travadas') + ' ', 'lab'], [p ? String(p.hitches) : '—', p ? G('hit', s.gHit) : 'none']];
  if (s.missed === null && s.direct) pacing.push([' · ' + t('Pulados') + ' ', 'lab'], [t('0 (captura direta)'), 'good']);
  else pacing.push([' · ' + t('Pulados') + ' ', 'lab'], [s.missed === null ? '—' : String(s.missed), G('miss', s.gMiss)], [o && num(o.presented) ? ' ' + t('de {0}', o.presented) : '', 'lab']);
  setParts(els.pacingLine, pacing);
  const f = s.fl;
  if (f) {
   const rate = s.dropRate;
   setParts(els.fluLine, [[t('Espera da Fluidez') + ' ', 'lab'], [num(f.extraMs) ? '+' + fmtMs(f.extraMs) + ' ms' : '—', G('wait', s.gWait)], [' · ' + t('descartados') + ' ', 'lab'],
    [num(rate) ? fmtInt(rate) + '/min' : '—', G('drops', grade('drops', rate))]]);
  } else setParts(els.fluLine, []);
  setA(els.fluLine, 'data-hide', f ? null : '');
 }
 // Updates section 02: output resolution line, the adaptation readout and the QP meter.
 function updateNitidez(s) {
  setParts(els.outputOut, [[status.resolution || '—', null], [num(status.display) && status.display > 0 ? ' · ' + t('vídeo na tela {0}p', status.display) : '', 'lab']]);
  setA(els.outputOut, 'data-hide', s.on && status.resolution ? null : '');
  const a = status.adaptive;
  if (!settingValue('adaptive')) { setParts(els.adaptiveOut, [[t('Desligado: usa os valores do Ajuste fino.'), 'lab']]); setA(els.qpPos, 'data-hide', ''); return; }
  if (settings.mode !== 'filtered') setParts(els.adaptiveOut, [[t('Pausado durante a Comparação.'), 'ok']]);
  else if (!a) setParts(els.adaptiveOut, [[t(status.net && num(status.net.bitrateMbps) && !num(status.net.qp) ? 'Este aparelho não informa o QP: estimando pela taxa de bits…' : 'Aguardando o QP do stream…'), 'lab']]);
  else {
   const k = a.scales || {}, scales = [' → ' + t('limpeza ×{0} · degradês ×{1} · detalhe ×{2}', fmt(k.cleanup, 2), fmt(k.deband, 2), fmt(k.detail, 2)), 'lab'];
   if (a.source === 'bitrate') setParts(els.adaptiveOut, [[t('Estimado pela taxa de bits (sem QP neste aparelho):') + ' ', 'lab'], [fmt(a.bitsPerPixel, 2) + ' bit/pixel', null], [' ≈ QP ', 'lab'], [fmtInt(a.qpEstimate), G('qp', grade('qp', a.qpEstimate))], [' · ' + t('nível') + ' ', 'lab'], [fmt(a.level, 1), null], scales]);
   else setParts(els.adaptiveOut, [['QP ', 'lab'], [fmtInt(a.qp), G('qp-now', grade('qp', a.qp))], [' · ' + t('médio') + ' ', 'lab'], [fmt(a.qpMean, 1), G('qp', s.gQp)], [' · ' + t('nível') + ' ', 'lab'], [fmt(a.level, 1), null], scales]);
  }
  const pos = a && num(a.qpMean) ? a.qpMean : a && num(a.qpEstimate) ? a.qpEstimate : null;
  if (pos !== null) { setA(els.qpPos, 'data-hide', null); setS(els.qpPos, 'transform', `translateX(${(Math.min(1, Math.max(0, (pos - 20) / 16)) * 100).toFixed(1)}%)`); }
  else setA(els.qpPos, 'data-hide', '');
 }
 const NEURAL_TAG = {cut: ['Cortada', 'ok'], 'no-float': ['Sem float', 'ok'], running: ['Rodando', 'good']};
 // Updates section 03: neural/antialias/temporal tags and each slider's adapted value (→ x%, ghost notch).
 function updateAjuste() {
  const applying = adaptiveApplying(), k = status.adaptive?.scales || {}, nt = NEURAL_TAG[status.neural] || ['EXP', null];
  els.treat.neural.lab.setTag(nt[0] === 'EXP' ? nt[0] : t(nt[0]), nt[1]);
  // Audit C02: the value asked for stays on the slider; the tag says when the GPU budget turned it off.
  const cuts = settings.mode === 'filtered' && api.active ? status.effective?.cuts : null;
  els.treat.antialias.lab.setTag(cuts?.antialias ? t('Cortado') : '', 'ok');
  els.treat.temporal.lab.setTag(cuts?.temporal ? t('Cortado') : '', 'ok');
  for (const key of ['cleanup', 'deband', 'detail']) {
   const c = els.treat[key];
   if (applying && num(k[key])) {
    const eff = Math.min(1, settings[key] * k[key]);
    const same = Math.round(eff * 100) === Math.round(settings[key] * 100);
    setT(c.v2, '→ ' + Math.round(eff * 100) + '%'); setA(c.v2, 'data-hide', same ? '' : null);
    setS(c.ghost, '--nf', eff.toFixed(3)); setA(c.ghost, 'data-hide', same ? '' : null);
   } else { setA(c.v2, 'data-hide', ''); setA(c.ghost, 'data-hide', ''); }
  }
 }
 // Updates section 04: GPU meter (timer or fence estimate), budget cuts, latency bar and stream stats.
 function updateDesempenho(s) {
  const L = settings.gpuBudget || 10, gpuG = G('gpu', s.gGpu);
  els.budget.updateHint();
  // status.measurement starts as 'cadence' and is only known once a frame is published: before that, the neutral texts.
  setT(els.gpuCap, status.measurement === 'cadence' && s.on ? t('Tratamento (GPU ≈ fence, p95)') : t('Tratamento (GPU p95)'));
  if (status.measurement === 'cadence' && s.on && s.gpuEst !== null) {
   // Fence estimate against the frame interval (33 ms at 30 FPS): an upper bound, it includes queued work.
   const T = 1000 / s.N, scaleMax = Math.max(2 * T, s.gpuEst), g = G('gpu-est', s.gGpuEst);
   setA(els.gpuMeter, 'data-hide', null);
   setT(els.gpuText, t('≈{0} ms de {1} ms por quadro', fmtMs(s.gpuEst), fmtInt(T))); setA(els.gpuText, 'data-g', g);
   setS(els.gpuFill, 'transform', `scaleX(${(s.gpuEst / scaleMax).toFixed(3)})`); setA(els.gpuFill, 'data-g', g);
   setS(els.gpuTick, 'transform', `translateX(${(T / scaleMax * 100).toFixed(1)}%)`);
   setT(els.gpuNote, status.gpuEstimate?.fenceScope === 'before-final' ? t('A fence mede até o fim da etapa anterior ao passe final. O envio ao canvas ocorre depois. A estimativa inclui o tempo na fila da GPU.') : t('Estimado por fence (sem cronômetro de GPU neste navegador): limite superior, até a GPU concluir o quadro, com a fila. A redução automática segue a cadência.')); setA(els.gpuNote, 'data-hide', null);
  } else if (status.measurement === 'cadence' && s.on) {
   setT(els.gpuText, '—'); setA(els.gpuText, 'data-g', 'none'); setS(els.gpuFill, 'transform', 'scaleX(0)'); setA(els.gpuMeter, 'data-hide', '');
   setT(els.gpuNote, t('Sem cronômetro de GPU neste navegador: o valor virá de um fence (limite superior); a redução automática segue a cadência.')); setA(els.gpuNote, 'data-hide', null);
  } else {
   const p95 = s.gpu, scaleMax = Math.max(2 * L, p95 || 0);
   setA(els.gpuMeter, 'data-hide', null);
   setT(els.gpuText, p95 === null ? '—' : t('{0} ms de {1} ms', fmtMs(p95), L)); setA(els.gpuText, 'data-g', p95 === null ? 'none' : gpuG);
   setS(els.gpuFill, 'transform', `scaleX(${p95 === null ? 0 : (p95 / scaleMax).toFixed(3)})`); setA(els.gpuFill, 'data-g', gpuG);
   setS(els.gpuTick, 'transform', `translateX(${(L / scaleMax * 100).toFixed(1)}%)`);
   setA(els.gpuNote, 'data-hide', '');
  }
  // Every cut of the current budget, oldest first (audit C02): a later cut no longer hides an earlier one.
  const cutList = s.on && status.cuts?.length ? status.cuts.map(c => c.reason) : status.adaptation && s.on ? [status.adaptation] : [];
  setParts(els.adaptation, cutList.length ? cutList.flatMap((r, i) => [[(i ? ' · ' : '') + '↓ ' + r, 'ok']]) : [[t('Nenhuma redução automática'), 'dim']]);
  const lat = s.lat, flOn = settingValue('fluidity') !== 'off', segs = [lat.rtt, lat.buffer, lat.decode, lat.gpu, flOn ? lat.wait : 0];
  [...els.latBar.children].forEach((sp, i) => setS(sp, 'flex-grow', String(num(segs[i]) ? Math.max(0, +segs[i].toFixed(1)) : 0)));
  setT(els.latTotal, lat.total === null ? '—' : '≈' + fmtInt(lat.total) + ' ms'); setA(els.latTotal, 'data-g', G('total', s.gTotal));
  const legend = [[lat.rtt, 'rtt', s.gRtt], [lat.buffer, 'buf', s.gBuf], [lat.decode, 'dec', s.gDec], [s.gpu !== null ? s.gpu : s.gpuEst !== null ? lat.gpu : null, s.gpu !== null ? 'gpu' : 'gpu-est', s.gGpuShow], [s.fl ? s.fl.extraMs : null, 'wait', s.gWait]];
  legend.forEach(([v, key, g], i) => { setT(els.leg[i].v, num(v) ? fmtMs(v) + ' ms' : '—'); setA(els.leg[i].v, 'data-g', num(v) ? G(key, g) : 'none'); });
  setA(els.leg[4].row, 'data-hide', flOn ? null : '');
  const n = s.net;
  if (!n) { setParts(els.stream, [[t('Sem estatísticas do stream (abra um jogo).'), 'lab']]); for (const el of [els.decoder, els.quality, els.drops]) setParts(el, []); return; }
  setParts(els.stream, [[t('Vídeo recebido') + ' ', 'lab'], [n.width && n.height ? n.width + '×' + n.height : '—', n.height ? G('height', s.gHeight) : 'none'], [' · ' + fmtInt(n.fpsReceived) + ' FPS · ' + (n.codec || '—'), null]]);
  setParts(els.decoder, [[t('Decodificação') + ' ', 'lab'], [t({hardware: 'hardware', software: 'software (CPU)'}[n.decoder] || 'não informada'), G('dec-kind', s.gDecoder)],
   [(n.implementation ? ' (' + n.implementation + ')' : '') + ' · ', null], [fmtMs(n.decodeMs) + ' ms', G('dec', s.gDec)]]);
  setParts(els.quality, [['Bitrate ', 'lab'], [num(n.bitrateMbps) ? fmt(n.bitrateMbps, 1) + ' Mb/s' : '—', G('bitrate', s.gBitrate)], [' · ' + t('perda') + ' ', 'lab'], [num(n.lossPct) ? fmt(n.lossPct, 1) + '%' : '—', G('loss', s.gLoss)],
   ...(s.qpEst !== null ? [[' · QP ', 'lab'], ['≈' + fmtInt(s.qpEst) + ' ' + t('(pela taxa de bits)'), G('qp', grade('qp', s.qpEst))]] : [[' · QP ', 'lab'], [fmtInt(s.qp), G('qp', s.gQp)]])]);
  setParts(els.drops, [[t('Decodificador (1 s):') + ' ', 'lab'], [t('{0} descartados', fmtInt(n.framesDropped)), n.framesDropped > 0 ? 'ok' : null], [' · ', 'lab'], [t('{0} congelamentos', fmtInt(n.freezes)), n.freezes > 0 ? 'ok' : null]]);
 }
 // Updates section 05's measurement button label and status line (with elapsed time).
 function updateMeasure() {
  setT(els.measureStart._label, t(api.measuring ? 'Reiniciar medição' : 'Iniciar medição'));
  setParts(els.measureLine, [[api.measuring ? t('Medindo · {0}', clock() || '…') : t(els.measureMsg || 'Pronta'), api.measuring ? 'ok' : 'lab']]);
 }

 /* ------------------------------ Android refresh rate ------------------------------ */
 const refreshNow = () => { try { return Number(window.BxAndroid?.getRefreshRate?.()) || 0; } catch { return 0; } };
 // Display refresh rates (Hz) the Android app reports, or [] without the bridge.
 const refreshRates = () => { try { return JSON.parse(window.BxAndroid.getRefreshRates()).map(Number).filter(v => v > 0); } catch { return []; } };
 // Added lazily after Suavidade on the first tick that sees the app bridge.
 function ensureRefreshRow() {
  if (els.refresh || !window.BxAndroid?.getRefreshRates) return;
  const values = [0, ...refreshRates()], cur = refreshNow();
  if (!values.includes(cur)) values.push(cur);
  let last = cur;
  els.refresh = choice({key: 'refreshRate', label: t('Taxa da tela'), tag: 'APP', opts: values.map(v => [v, v ? v + ' Hz' : t('Sistema')]), get: refreshNow,
   // Asks the Android app for refresh rate v (0 = system) and re-evaluates the verdict.
   set: v => { if (v === last) return; last = v; try { window.BxAndroid.setRefreshRate(v); } catch {} verdict.dirty = true; },
   // Hint: 60/120 Hz are multiples of 30/60 FPS; 90 Hz misaligns the pacing.
   hint: () => t('60 ou 120 Hz são múltiplos de 30/60 FPS e evitam tremulação; 90 Hz desalinha o ritmo.')});
  els.refreshOut = out('refresh'); els.refresh.row.append(els.refreshOut);
  els.smooth.row.after(els.refresh.row);
 }

 /* ------------------------------ verdict (section 01) ------------------------------ */
 const verdict = {shown: null, cand: null, action: null, dirty: true};
 // Picks the Fluidez verdict for snapshot s: {text, g: grade, a?: suggested action {label, fn}}.
 function evaluate(s) {
  const fl = settingValue('fluidity'), act = (label, fn) => ({label, fn});
  const turnOn = act(t('Ligar Fluidez'), e => commit('fluidity', 'balanced', e));
  if (!s.p) return {text: t('Sem dados de ritmo ainda.'), g: 'none'};
  const D = s.gDev, S = s.gSrv, Ar = s.gArr, arBad = Ar === 'ok' || Ar === 'bad', dBad = D === 'ok' || D === 'bad', N = s.N;
  if (s.missed !== null && s.missed >= 3) {
   if (fl !== 'off' && settingValue('capture') === 'video' && api.directSupported()) return {text: t('Quadros pulados antes do tratamento: a captura direta evita isso.'), g: 'bad', a: act(t('Usar captura direta'), e => commit('capture', 'direct', e))};
   if (fl === 'off') return {text: t('Quadros pulados antes do tratamento: a Fluidez com captura direta evita isso.'), g: 'bad', a: turnOn};
   return {text: t('Quadros pulados: a GPU está sem folga. Reduza a Resolução de saída ou o limite da GPU.'), g: 'bad'};
  }
  // Frames dropped by the pacer are skipped content even when the interval on screen looks steady.
  if (fl !== 'off' && grade('drops', s.dropRate) === 'bad') {
   const a = settingValue('capture') === 'video' && api.directSupported() ? act(t('Usar captura direta'), e => commit('capture', 'direct', e)) : fl === 'max' ? act(t('Usar Equilibrada'), e => commit('fluidity', 'balanced', e)) : null;
   return {text: t('A Fluidez está descartando quadros ({0}/min): eles chegam juntos demais.', fmtInt(s.dropRate)), g: 'ok', a};
  }
  if (D === 'good' && s.p.hitches === 0) return {text: t('Ritmo estável.') + (arBad && fl !== 'off' ? ' ' + t('A Fluidez está compensando a rede.') : ''), g: 'good'};
  const R = refreshNow();
  if (R > 0 && R % N) {
   const to = refreshRates().includes(120) ? 120 : 60;
   return {text: t('Tela em {0} Hz não é múltiplo de {1} FPS: use 60 ou 120 Hz.', R, N), g: 'ok', a: act(t('Usar {0} Hz', to), () => { try { window.BxAndroid.setRefreshRate(to); } catch {} })};
  }
  if (S === 'bad' && fl === 'auto') return {text: t('O jogo/servidor está irregular. A Fluidez Auto passa para a Máxima.'), g: 'ok'};
  if (S === 'bad') return {text: t('O jogo/servidor está irregular. A Fluidez Máxima uniformiza (com mais espera).'), g: 'ok', a: fl !== 'max' ? act(t('Usar Máxima'), e => commit('fluidity', 'max', e)) : null};
  if (arBad && dBad && fl === 'off') return {text: t('A rede está oscilando. A Fluidez Equilibrada corrige.'), g: 'ok', a: turnOn};
  if (arBad && fl !== 'off' && settings.smoothing === 0 && s.p.hitches >= 1) return {text: t('Chegada irregular mesmo com a Fluidez: mais buffer ajuda.'), g: 'ok', a: act(t('Suavidade 33 ms'), e => commit('smoothing', 33, e))};
  if (fl !== 'off' && s.fl && num(s.fl.extraMs) && s.fl.extraMs > s.T)
   return {text: t('Espera alta (+{0} ms).', fmtMs(s.fl.extraMs)) + (fl === 'max' ? ' ' + t('A Equilibrada espera menos.') : ''), g: 'ok', a: fl === 'max' ? act(t('Usar Equilibrada'), e => commit('fluidity', 'balanced', e)) : null};
  if (dBad && Ar === 'good') {
   if (fl === 'off') return {text: t('Oscilação no aparelho/tela. Ative a Fluidez.'), g: 'ok', a: turnOn};
   return {text: t('Oscilação no aparelho/tela.') + ' ' + t(window.BxAndroid ? 'Fixe a tela em 60/120 Hz.' : 'Confira se a TV está em 60 Hz.'), g: 'ok'};
  }
  return {text: t('Ritmo oscilando.'), g: 'ok'};
 }
 // New verdicts commit after 2 identical evaluations 2 s apart; settings changes re-evaluate at once.
 function updateVerdict(s, force) {
  const r = evaluate(s), key = r.text + '|' + (r.a ? r.a.label : '');
  if (!force && verdict.shown !== null && key !== verdict.shown && verdict.cand !== key) { verdict.cand = key; return; }
  verdict.cand = null;
  if (verdict.shown === key) return;
  const b = els.verdictBtn;
  // Keep a focused suggestion until focus leaves it (focusout marks the verdict dirty).
  if (doc.activeElement === b && !r.a) return;
  verdict.shown = key;
  setT(els.verdictTx, r.text); setA(els.verdict, 'data-g', r.g);
  verdict.action = r.a ? e => { cancelPending(); r.a.fn(e); syncAll(); verdict.dirty = true; } : null;
  if (r.a) { setT(b._label, r.a.label); b.tabIndex = 0; setA(b, 'data-off', null); }
  else whenUnfocused(b, () => { b.tabIndex = -1; setA(b, 'data-off', true); });
 }

 /* ------------------------------ native row, sticky, canvas, tier ------------------------------ */
 function muteNative() {
  try {
   const row = root?.parentElement && [...root.parentElement.children].find(e => e.prefKey === 'video.processing.sharpness');
   row?.classList.toggle('bxif-native-muted', api.nativePref('video.player.type') === 'webgl2');
   row?.setAttribute('data-bxif-note', t('Substituída pela Nitidez do Tratamento de imagem'));
  } catch {}
 }
 // Sets --bxif-sticky to the height of Better xCloud's sticky game selector (+ tips) so focus scrolls clear it.
 function readSticky() {
  try {
   // The sticky game selector, plus its tips line when Better xCloud shows it (per-game profile).
   const sel = els.sticky = (root.closest('.bx-settings-tab-contents') || doc).querySelector('.bx-stream-settings-selection:not(.bx-gone)');
   const tips = sel?.querySelector(':scope > p:not(.bx-gone)');
   root.style.setProperty('--bxif-sticky', (sel ? sel.offsetHeight + (tips ? tips.offsetHeight : 0) + 8 : 0) + 'px');
  } catch {}
 }
 const MQ = {phone: '(max-height:500px)', couch: '(min-height:900px)'};
 let mqs = null;
 // Screen tier from media queries: 'phone' (≤500 px tall), 'couch' (≥900 px) or 'regular'.
 function tierNow() { try { return matchMedia(MQ.phone).matches ? 'phone' : matchMedia(MQ.couch).matches ? 'couch' : 'regular'; } catch { return 'regular'; } }
 // Once: updates data-tier and the sparkline on tier or devicePixelRatio changes.
 function watchTier() {
  if (mqs) return;
  // Re-applies the tier and resizes the sparkline.
  const on = () => { if (root) root.dataset.tier = tierNow(); resizeSpark(); };
  try { mqs = [matchMedia(MQ.phone), matchMedia(MQ.couch)]; for (const m of mqs) m.addEventListener('change', on); } catch { mqs = []; }
  watchDpr(resizeSpark);
 }
 let sparkSize = null, ro = null;
 // Resizes the sparkline backing store to its CSS size and redraws it.
 function resizeSpark() {
  if (!sparkSize || !els.spark) return;
  sizeCanvas(els.spark, sparkSize.w, sparkSize.h);
  if (lastSnap) drawSparkline(els.spark, status.intervals, {count: 240, T: lastSnap.T, dim: !lastSnap.on});
 }
 // Once: observes the sparkline's size and resizes it on change.
 function watchSpark() {
  if (ro || typeof ResizeObserver !== 'function') return;
  ro = new ResizeObserver(entries => {
   const r = entries[entries.length - 1].contentRect;
   if (!r.width || !r.height) return;
   sparkSize = {w: r.width, h: r.height}; resizeSpark();
  });
  ro.observe(els.spark);
 }

 /* ------------------------------ lifecycle ------------------------------ */
 let timer = 0, visible = false, tickN = 0, io = null;
 // One 2 Hz tick: snapshot, re-sync settings changed elsewhere, then header, live card, verdict, open sections.
 function refresh() {
  tickN++;
  G.tick();
  runDeferred(doc.activeElement);
  const s = lastSnap = snapshot();
  s.dropRate = drops.push(s.fl ? s.fl.dropped : null);
  if (tickN % 4 === 0 && sigOf() !== lastSig) syncAll(true);
  ensureRefreshRow(); muteNative();
  updateHeader(); updateWarnings(); updateLive(s); updateSummaries(s);
  if (tickN % 4 === 1 || verdict.dirty) { updateVerdict(s, verdict.dirty || verdict.shown === null); verdict.dirty = false; }
  for (const sec of sections) if (sec.open && sec.update) sec.update(s);
 }
 // 2 Hz while the panel is on screen; nothing runs while it is scrolled away, hidden or removed.
 function loop() {
  timer = 0;
  if (!visible) return;
  if (!root.isConnected) { stop(); return; }
  timer = setTimeout(loop, 500);
  try { refresh(); } catch (error) { console.warn('[BxImageFilter panel]', error); }
 }
 // Starts the 2 Hz loop when the panel becomes visible.
 function start() {
  if (visible) return;
  visible = true; api.panelOpen = true;
  readSticky(); watchSpark();
  loop();
 }
 // Stops the loop: flushes pending settings, clears flashes and the reset confirm, drops the sparkline observer.
 function stop() {
  visible = false; api.panelOpen = false;
  clearTimeout(timer); timer = 0;
  for (const k of [...pending.keys()]) flush(k);
  for (const b of flashes) { clearTimeout(b._flash); b._flash = 0; }
  flashes.clear();
  if (els.copy) setT(els.copy._label, t('Copiar configuração'));
  if (resetTimer) disarm(); else if (els.reset) setT(els.reset._label, t('Restaurar tratamento'));
  ro?.disconnect(); ro = null;
 }
 // Starts/stops the loop as the panel enters/leaves the viewport (starts at once without IntersectionObserver).
 function observe() {
  io?.disconnect();
  if (typeof IntersectionObserver !== 'function') { start(); return; }
  io = new IntersectionObserver(entries => {
   const e = entries[entries.length - 1];
   if (e.isIntersecting && root.isConnected) start(); else stop();
  });
  io.observe(root);
 }
 // Input method: the focus ring only for keyboard/gamepad (Better xCloud sets html[data-active-input]).
 let watching = false, lastPointer = -1e9;
 // Once: tracks pointer vs keyboard/gamepad input for focus rings; stops/resumes on pagehide/pageshow.
 function watchInput() {
  if (watching) return;
  watching = true;
  window.addEventListener('pointerdown', () => { lastPointer = performance.now(); setNav('0'); }, {capture: true, passive: true});
  window.addEventListener('keydown', () => setNav('1'), true);
  try { new MutationObserver(() => setNav('1')).observe(doc.documentElement, {attributes: true, attributeFilter: ['data-active-input']}); } catch {}
  window.addEventListener('pagehide', () => { stop(); io?.disconnect(); io = null; });
  window.addEventListener('pageshow', e => { if (e.persisted && root?.isConnected) observe(); });
 }
 // Called by Better xCloud each time it renders the Display tab (also after it rebuilds the menu).
 function mount(parent) {
  ensureStyle('panel', CSS);
  if (!root) { root = build(); syncAll(); }
  const anchor = [...parent.children].find(e => e.prefKey === 'video.player.type');
  const h2 = anchor ? null : [...parent.querySelectorAll(':scope > h2')].pop();
  if (anchor) anchor.after(root); else if (h2) h2.after(root); else parent.append(root);
  nav = doc.documentElement.hasAttribute('data-active-input') ? '1' : '0'; root.dataset.nav = nav;
  root.dataset.tier = tierNow();
  watchInput(); watchTier();
  stop(); syncAll();
  observe();
  requestAnimationFrame(muteNative);
 }
 // timers(): timers this panel holds right now (the harness checks it drops to 0 after removal).
 api.panel = {mount, timers: () => (timer ? 1 : 0) + pending.size + flashes.size + (resetTimer ? 1 : 0)};
})();

// In-game HUD: small translucent indicators over the game while playing. Reads window.BxImageFilter
// through api.ui (panel.js); never focusable, never takes pointer events, updates at 2 Hz, and with
// settings.hud 'off' nothing exists and no timer runs.
(() => {
 const api = window.BxImageFilter, settings = api.settings, status = api.status, doc = document, ui = api.ui;
 const t = globalThis.BxI18n?.t || ((s, ...a) => s.replace(/\{(\d)\}/g, (m, i) => a[i] ?? m));
 if (!ui) { api.hud = {update() {}, timers: () => 0}; return; }
 const {fmt, fmtMs, fmtInt, grade, createHysteresis, dropRate, drawSparkline, sizeCanvas, stateWord, snapshot, ensureStyle, LEVEL} = ui;
 const CSS = `
.bxif-hud{--s:1;--bxif-ixl:max(16px,2.5vw);--bxif-ixr:max(16px,2.5vw);--bxif-iyt:max(16px,2.5vh);--bxif-iyb:max(16px,2.5vh);
 --hg-good:#4fe0d2;--hg-ok:#ffd666;--hg-bad:#ff7b86;--hg-info:#8fb6ff;--hg-none:#9aa0aa;--hl:#b3b9c3;
 position:fixed;z-index:1900;display:none;box-sizing:border-box;margin:0;pointer-events:none;user-select:none;-webkit-user-select:none;
 contain:layout paint style;will-change:transform;
 padding:calc(4px*var(--s)) calc(7px*var(--s));border-radius:calc(6px*var(--s));
 background:rgba(10,11,13,.8);border:1px solid rgba(255,255,255,.08);color:#f3f5f8;text-shadow:0 1px 1px rgba(0,0,0,.7);
 font:400 calc(11.5px*var(--s))/1 Bahnschrift,"Roboto Condensed","sans-serif-condensed","Arial Narrow",sans-serif;font-stretch:87.5%;
 font-variant-numeric:tabular-nums lining-nums;letter-spacing:normal;text-align:left;text-transform:none;white-space:nowrap}
.bxif-hud *{box-sizing:border-box}
@media (min-height:640px){.bxif-hud{--s:1.35}}
@media (min-height:1000px){.bxif-hud{--s:1.6}}
@media (max-height:500px){.bxif-hud{--bxif-ixl:max(8px,env(safe-area-inset-left));--bxif-ixr:max(8px,env(safe-area-inset-right));--bxif-iyt:max(8px,env(safe-area-inset-top));--bxif-iyb:max(8px,env(safe-area-inset-bottom))}}
.bxif-hud[data-show]{display:block;animation:bxif-hud-in .15s ease-out}
/* Overall state on the frame, apart from the FPS mark. */
.bxif-hud[data-overall=ok]{border-color:rgba(255,214,102,.55)}.bxif-hud[data-overall=bad]{border-color:rgba(255,123,134,.7)}
.bxif-hud[data-calm]{opacity:.6;transition:opacity .3s}
.bxif-hud[data-hiding]{opacity:0;transition:opacity .15s}
@keyframes bxif-hud-in{from{opacity:0}}
.bxif-hud[data-pos$=left]{left:calc(var(--bxif-ixl) + var(--bxif-gx,0px))}
.bxif-hud[data-pos$=right]{right:calc(var(--bxif-ixr) + var(--bxif-gx,0px))}
.bxif-hud[data-pos^=top]{top:max(var(--bxif-iyt),var(--bxif-top,0px))}
.bxif-hud[data-pos^=bottom]{bottom:var(--bxif-iyb)}
.bxif-hud [data-off]{display:none!important}
.bxif-hud [data-g=ok]{color:var(--hg-ok)}.bxif-hud [data-g=bad]{color:var(--hg-bad)}.bxif-hud [data-g=info]{color:var(--hg-info)}.bxif-hud [data-g=none]{color:var(--hg-none)}
.bxif-h-dot{flex:none;display:inline-block;width:calc(7px*var(--s));height:calc(7px*var(--s));border-radius:50%;background:var(--hg-none)}
.bxif-h-dot[data-g=good]{background:var(--hg-good)}.bxif-h-dot[data-g=ok]{background:var(--hg-ok);border-radius:1px;transform:rotate(45deg) scale(.82)}
.bxif-h-dot[data-g=bad]{background:var(--hg-bad);width:calc(8px*var(--s));border-radius:0;clip-path:polygon(50% 0,100% 100%,0 100%)}
.bxif-h-dot[data-g=info]{background:none;box-shadow:inset 0 0 0 calc(1.75px*var(--s)) var(--hg-info)}
.bxif-h-dot[data-g=none]{background:none;box-shadow:inset 0 0 0 calc(1.25px*var(--s)) var(--hg-none)}
.bxif-h-k{font-size:calc(9.5px*var(--s));font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--hl)}
.bxif-h-v{font-weight:600}
.bxif-h-s{font-size:calc(10.5px*var(--s));font-weight:500;color:var(--hl)}
.bxif-h-fps{font-size:calc(15px*var(--s));font-weight:700;min-width:3ch;text-align:right;letter-spacing:-.01em}
.bxif-h-tag{font-size:calc(9.5px*var(--s));font-weight:700;letter-spacing:.06em;line-height:1;padding:calc(1.5px*var(--s)) calc(3px*var(--s)) calc(1px*var(--s));border:1px solid currentColor;border-radius:calc(3px*var(--s))}
.bxif-h-badge{flex:none;display:inline-block;min-width:calc(14px*var(--s));height:calc(14px*var(--s));padding:0 calc(3px*var(--s));border-radius:calc(4px*var(--s));
 font-size:calc(10px*var(--s));font-weight:800;line-height:calc(14px*var(--s));text-align:center;text-shadow:none;color:#101114!important;background:var(--hg-ok)}
.bxif-h-badge[data-g=bad]{background:var(--hg-bad)}.bxif-h-badge[data-g=info]{background:var(--hg-info)}
.bxif-h-spark{display:block;flex:none}
.bxif-h-chip{display:inline-block;font-size:calc(10px*var(--s));font-weight:700;letter-spacing:.04em;line-height:1;padding:calc(2px*var(--s)) calc(4px*var(--s));border-radius:calc(3px*var(--s));background:rgba(255,123,134,.16);color:var(--hg-bad)}
/* card (compact) */
.bxif-h-l1,.bxif-h-l2,.bxif-h-l3{display:flex;align-items:center;gap:calc(5px*var(--s))}
.bxif-h-l1{height:calc(18px*var(--s))}
.bxif-h-l1>.bxif-h-k{margin-left:calc(-2px*var(--s))}
.bxif-h-l1>.bxif-h-spark{width:calc(56px*var(--s));height:calc(12px*var(--s));margin:0 0 0 auto;padding-left:calc(3px*var(--s))}
.bxif-h-l2{height:calc(14px*var(--s));gap:calc(3px*var(--s))}
.bxif-h-l2>.bxif-h-v{text-align:right;margin-right:calc(4px*var(--s))}.bxif-h-l2>.bxif-h-v:last-child{margin-right:0}
.bxif-h-l3{height:calc(17px*var(--s));padding-top:calc(3px*var(--s));gap:calc(4px*var(--s))}
/* lateral (compact inside the letterbox bar) */
.bxif-hud[data-layout=lateral]{width:var(--bxif-w,68px);padding:calc(6px*var(--s)) calc(4px*var(--s));background:rgba(10,11,13,.55);text-align:center}
.bxif-h-col .bxif-h-s{font-size:calc(9.5px*var(--s))}
.bxif-hud[data-layout=lateral][data-pos$=left]{left:var(--bxif-lx,4px)}
.bxif-hud[data-layout=lateral][data-pos$=right]{right:var(--bxif-lx,4px)}
.bxif-hud[data-layout=lateral][data-pos^=top]{top:max(8px,env(safe-area-inset-top),var(--bxif-top,0px))}
.bxif-hud[data-layout=lateral][data-pos^=bottom]{bottom:max(8px,env(safe-area-inset-bottom),var(--bxif-gy,0px))}
.bxif-h-col{display:flex;flex-direction:column;align-items:center;gap:calc(2px*var(--s))}
.bxif-h-col>div{display:flex;align-items:center;justify-content:center;gap:calc(4px*var(--s))}
.bxif-h-col .bxif-h-fps{min-width:0}
.bxif-h-col>.bxif-h-spark{height:calc(12px*var(--s));margin:calc(3px*var(--s)) 0}
.bxif-h-col>.bxif-h-cap{margin-top:calc(3px*var(--s))}
/* full */
.bxif-hud[data-layout=full]{width:calc(236px*var(--s));padding:calc(6px*var(--s)) calc(8px*var(--s)) calc(4px*var(--s))}
.bxif-h-head{display:flex;align-items:center;gap:calc(5px*var(--s));height:calc(18px*var(--s))}
.bxif-h-word{flex:1;min-width:0;overflow:hidden;font-size:calc(9.5px*var(--s));font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--hg-good)}
.bxif-h-big{font-size:calc(16px*var(--s));font-weight:700;min-width:3ch;text-align:right}
.bxif-hud[data-layout=full] .bxif-h-spark{width:calc(220px*var(--s));height:calc(24px*var(--s));margin:calc(3px*var(--s)) 0 calc(4px*var(--s))}
.bxif-h-grp{border-top:1px solid rgba(255,255,255,.10);padding:calc(2px*var(--s)) 0}
.bxif-h-row{display:flex;align-items:center;height:calc(14px*var(--s));min-width:0}
.bxif-h-row>.bxif-h-k{flex:none;width:calc(62px*var(--s))}
.bxif-h-val{display:block;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.bxif-h-bar{flex:none;display:flex;gap:1px;width:calc(72px*var(--s));height:calc(5px*var(--s));margin-left:auto;border-radius:1px;overflow:hidden;background:rgba(255,255,255,.08)}
.bxif-h-bar>i{flex:0 1 0;min-width:0}
.bxif-h-leg{display:block;height:calc(13px*var(--s));line-height:calc(13px*var(--s));padding-left:calc(62px*var(--s));font-size:calc(10px*var(--s));overflow:hidden}
.bxif-h-warn{display:flex;align-items:center;gap:calc(5px*var(--s));height:calc(17px*var(--s));min-width:0}
.bxif-h-warn>.bxif-h-val{font-weight:500;font-size:calc(10.5px*var(--s))}
@media (prefers-reduced-motion:reduce){.bxif-hud,.bxif-hud *{transition:none!important;animation:none!important}}
`;
 const STEP = 500, WATCH = 1000, CHIPS = 2;
 // Latency bar segments and their legend letters (network, buffer, decoding, treatment, wait): hues apart from the
 // grade colours (yellow/red), so a segment never reads as a warning.
 const SEG = ['#5aa9ff', '#b48cff', '#ff9f5a', '#5fd38d', '#e879c6'];
 // Severity rank of a grade: bad 3, ok 2, good/info 1, else 0.
 const RANK = v => v === 'bad' ? 3 : v === 'ok' ? 2 : v === 'good' || v === 'info' ? 1 : 0;
 // True for a finite number.
 const num = v => typeof v === 'number' && Number.isFinite(v);
 // HUD scale (--s) from the same media queries as the CSS.
 const scaleNow = () => { try { return matchMedia('(min-height:1000px)').matches ? 1.6 : matchMedia('(min-height:640px)').matches ? 1.35 : 1; } catch { return 1; } };

 let el = null, f = null, built = '', showing = false, n = 0, calm = 0, s = 1, safe = null, lastNet = null, lastNetAt = 0;
 let watchTimer = 0, loopTimer = 0, fadeTimer = 0, mqs = [], dprOff = null, layoutDirty = true;
 const G = createHysteresis(), drops = dropRate();

 // A field is a span holding one Text node; writes happen only when its text or grade changed.
 // In the HUD good values stay white: only ok/bad/info/none get a color.
 const E = (tag, cls, ...kids) => { const e = doc.createElement(tag); if (cls) e.className = cls; for (const k of kids) e.append(k); return e; };
 // New field: a span with one Text node; g caches its grade.
 function field(cls = 'bxif-h-v', initial = '—') { const t = doc.createTextNode(initial); return {e: E('span', cls, t), t, g: undefined}; }
 // Label span (bxif-h-k); sub: secondary-text span (bxif-h-s).
 const lab = text => E('span', 'bxif-h-k', text), sub = text => E('span', 'bxif-h-s', text);
 // Writes a field's text and grade only when changed; 'good' clears the color (no data-g).
 function put(x, text, g) {
  if (x.t.data !== text) x.t.data = text;
  const v = g && g !== 'good' ? g : null;
  if (x.g !== v) { x.g = v; if (v) x.e.setAttribute('data-g', v); else x.e.removeAttribute('data-g'); }
 }
 // Sets or removes an attribute only when it changed (cached on the element); true sets it empty.
 function attr(e, k, v) { const c = e._bxifH || (e._bxifH = {}); if (c[k] === v) return; c[k] = v; if (v === null || v === false || v === undefined) e.removeAttribute(k); else e.setAttribute(k, v === true ? '' : v); }
 // Sets a CSS property only when it changed (cached on the element).
 function prop(e, k, v) { const c = e._bxifP || (e._bxifP = {}); if (c[k] !== v) { c[k] = v; e.style.setProperty(k, v); } }
 // Hides or shows an element through data-off.
 const off = (e, flag) => attr(e, 'data-off', !!flag);
 // Grade dot element; set(g) writes its data-g ('none' when empty).
 function dot() { const e = E('i', 'bxif-h-dot'); return {e, set(g) { attr(e, 'data-g', g || 'none'); }}; }
 // Gives a field a minimum width in ch, so the layout does not jump as digits change.
 const minCh = (x, ch) => { x.e.style.display = 'inline-block'; x.e.style.minWidth = ch + 'ch'; return x; };

 // Builds the compact card into el: FPS line with sparkline, MS/TRAV/LAT/GPU line, chips line.
 function buildCard() {
  const d = dot(), fps = field('bxif-h-fps'), tag = field('bxif-h-tag', ''), badge = field('bxif-h-badge', ''), cv = E('canvas', 'bxif-h-spark');
  off(tag.e, true); off(badge.e, true);
  const rit = minCh(field(), 9), trav = minCh(field(), 2), lat = minCh(field(), 3), gpu = minCh(field(), 4);
  const chips = [field('bxif-h-chip', ''), field('bxif-h-chip', '')], l3 = E('div', 'bxif-h-l3', chips[0].e, chips[1].e);
  off(l3, true);
  el.append(E('div', 'bxif-h-l1', d.e, fps.e, lab('FPS'), tag.e, cv, badge.e), E('div', 'bxif-h-l2', lab('MS'), rit.e, lab(t('TRAV')), trav.e, lab('LAT'), lat.e, lab('GPU'), gpu.e), l3);
  return {kind: 'card', dot: d, fps, tag, badge, cv, gpu, rit, trav, lat, chips, chipEls: chips.map(c => c.e), l3, spark: {count: 60, w: 56, h: 12}};
 }
 // Builds the column for the black bar beside the video (w px wide); full adds every indicator.
 function buildLateral(w, full) {
  const d = dot(), fps = field('bxif-h-fps'), tag = field('bxif-h-tag', ''), badge = field('bxif-h-badge', ''), cv = E('canvas', 'bxif-h-spark');
  const rit = field(), ritDev = field('bxif-h-s'), trav = field(), lat = field(), gpu = field(), chips = [field('bxif-h-chip', ''), field('bxif-h-chip', '')];
  // Row div holding kids; cap: a caption row with a label.
  const line = (...kids) => E('div', null, ...kids), cap = text => { const e = line(lab(text)); e.className = 'bxif-h-cap'; return e; };
  const chipRows = chips.map(c => line(c.e)), badgeRow = line(badge.e), tagRow = line(tag.e);
  for (const e of [...chipRows, badgeRow, tagRow]) off(e, true);
  const sw = Math.max(20, w - 12);
  cv.style.width = sw + 'px';
  // Completo on the phone: the same column with every indicator, still inside the black bar.
  let extra = null;
  const rows = [cap('MS'), line(rit.e), line(ritDev.e)];
  if (full) {
   extra = {p95: field(), desc: field(), wait: field(), br: field(), qp: field(), loss: field()};
   extra.descRows = [cap(t('DESC/MIN')), line(extra.desc.e)]; extra.waitRows = [cap(t('ESPERA')), line(extra.wait.e)];
   rows.push(line(sub('p95 '), extra.p95.e), cap(t('TRAV')), line(trav.e), ...extra.descRows, ...extra.waitRows, cap('LAT'), line(lat.e),
    cap('MB/S'), line(extra.br.e), cap('QP'), line(extra.qp.e), cap(t('PERDA')), line(extra.loss.e));
  } else rows.push(cap(t('TRAV')), line(trav.e), cap('LAT'), line(lat.e));
  rows.push(cap('GPU'), line(gpu.e));
  el.append(E('div', 'bxif-h-col', line(d.e, fps.e), line(lab('FPS')), cv, ...rows, ...chipRows, badgeRow, tagRow));
  return {kind: 'lateral', dot: d, fps, tag, badge, cv, gpu, rit, ritDev, trav, lat, chips, chipEls: chipRows, badgeEl: badgeRow, tagEl: tagRow, extra, spark: {count: 60, w: sw / s, h: full ? 16 : 12}};
 }
 // Builds the full card: state, FPS, pacing, frames, Fluidez, GPU, latency bar, video, network and warning.
 function buildFull() {
  const d = dot(), word = field('bxif-h-word', ''), fps = field('bxif-h-big'), cv = E('canvas', 'bxif-h-spark');
  const mean = field(), dev = field(), p95 = field(), hit = field(), missParts = [sub(' · ' + t('pul') + ' '), null], miss = field(), descParts = [sub(' · ' + t('desc') + ' '), null, sub('/min')], desc = field();
  missParts[1] = miss.e; descParts[1] = desc.e;
  const wait = field(), capSep = sub(' · '), cap = field();
  const total = field(), bar = E('span', 'bxif-h-bar', ...SEG.map(c => { const e = E('i'); e.style.background = c; return e; }));
  const leg = ['R', 'B', 'D', 'T', t('E')].map((k, i) => { const key = sub((i ? ' · ' : '') + k + ' '); key.style.color = SEG[i]; return {k: key, v: field()}; });
  const gpu = field(), gpuMs = field();
  const vin = field(), vout = field(), codec = field('bxif-h-s', ''), dec = field();
  const br = field(), qp = field(), loss = field();
  const wbadge = field('bxif-h-badge', ''), wtext = field('bxif-h-val', '');
  // Labelled row: translated key k and a value span holding kids.
  const row = (k, ...kids) => E('div', 'bxif-h-row', lab(t(k)), E('span', 'bxif-h-val', ...kids));
  const warn = E('div', 'bxif-h-grp', E('div', 'bxif-h-warn', wbadge.e, wtext.e));
  off(warn, true);
  const legEl = E('div', 'bxif-h-leg'), videoRow = row('Vídeo', vin.e, sub('→'), vout.e, sub(' · '), codec.e, sub(' · '), dec.e);
  // Without a black bar on the phone the card stays short: no latency legend or video row.
  if (s === 1) { off(legEl, true); off(videoRow, true); }
  for (const x of leg) legEl.append(x.k, x.v.e);
  el.append(E('div', 'bxif-h-head', d.e, word.e, fps.e, lab('FPS')), cv,
   E('div', 'bxif-h-grp', row('Ritmo', mean.e, sub(' ms '), dev.e, sub(' · p95 '), p95.e), row('Quadros', sub(t('trav') + ' '), hit.e, ...missParts, ...descParts), row('Fluidez', wait.e, capSep, cap.e), row('GPU', gpu.e, sub(' · '), gpuMs.e, sub(' ms'))),
   E('div', 'bxif-h-grp', E('div', 'bxif-h-row', lab(t('Atraso est.')), total.e, bar), legEl),
   E('div', 'bxif-h-grp', videoRow, row('Rede', br.e, sub(' Mb/s · QP '), qp.e, sub(' · ' + t('perda') + ' '), loss.e)),
   warn);
  return {kind: 'full', dot: d, word, fps, cv, gpu, gpuMs, mean, dev, p95, hit, miss, missParts, desc, descParts, wait, capSep, cap, total, bar, leg, vin, vout, codec, dec, br, qp, loss, warn, wbadge, wtext,
   spark: {count: 240, w: 220, h: 24}};
 }

 /* ------------------------------ layout and placement ------------------------------ */
 // Safe-area insets (notch/cutout) from a probe, read once and after a resize.
 function readSafe() {
  const p = E('div');
  p.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;padding-left:env(safe-area-inset-left,0px);padding-right:env(safe-area-inset-right,0px)';
  doc.documentElement.append(p);
  const cs = getComputedStyle(p);
  safe = {left: parseFloat(cs.paddingLeft) || 0, right: parseFloat(cs.paddingRight) || 0};
  p.remove();
 }
 // Compact on the phone moves into the black bar beside a letterboxed video (16:9 or the chosen ratio).
 function lateral() {
  if (settings.hud === 'off' || s !== 1) return null;
  const pref = api.nativePref('video.ratio');
  if (pref === 'fill') return null;
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(pref || ''), ratio = m ? m[1] / m[2] : 16 / 9;
  if (!safe) readSafe();
  const bar = (window.innerWidth - window.innerHeight * ratio) / 2, inset = String(settings.hudPosition).endsWith('left') ? safe.left : safe.right, usable = bar - inset;
  if (!(usable >= 60)) return null;
  const w = Math.round(Math.min(76, Math.max(56, usable - 8)));
  return {w, x: Math.round(inset + (usable - w) / 2)};
 }
 // Resizes the sparkline canvas to the layout's spark size times the HUD scale.
 function sizeSpark() { if (f) sizeCanvas(f.cv, f.spark.w * s, f.spark.h * s); }
 // Rebuilds the inner DOM only when the mode or layout changed.
 function relayout() {
  layoutDirty = false;
  s = scaleNow();
  const lat = lateral(), want = lat ? 'lateral:' + lat.w + ':' + settings.hud : settings.hud === 'full' ? 'full' : 'card';
  attr(el, 'data-mode', settings.hud); attr(el, 'data-pos', settings.hudPosition);
  if (lat) { prop(el, '--bxif-w', lat.w + 'px'); prop(el, '--bxif-lx', lat.x + 'px'); }
  if (want === built) { sizeSpark(); return; }
  built = want; el.textContent = ''; G.reset();
  f = lat ? buildLateral(lat.w, settings.hud === 'full') : want === 'full' ? buildFull() : buildCard();
  attr(el, 'data-layout', f.kind);
  sizeSpark();
 }
 // Every 2 s at the start of a tick, before any write: below Better xCloud's stats bar when they
 // would overlap, and clear of its game bar in a bottom corner.
 function place() {
  const pos = settings.hudPosition, bar = pos.startsWith('top') ? doc.querySelector('.bx-stats-bar:not(.bx-gone)') : null, gb = doc.getElementById('bx-game-bar');
  let top = 0;
  if (bar) { const b = bar.getBoundingClientRect(), me = el.getBoundingClientRect(); if (b.width && b.height && b.left < me.right && b.right > me.left) top = Math.ceil(b.bottom + 4); }
  // The game bar (40×90 at the screen edge) sits in the letterbox bar too: the lateral column goes above it.
  const clash = gb && gb.getAttribute('data-position') === pos, lat = f?.kind === 'lateral';
  prop(el, '--bxif-top', top + 'px'); prop(el, '--bxif-gx', (clash && !lat ? 48 : 0) + 'px'); prop(el, '--bxif-gy', (clash && lat ? 98 : 0) + 'px');
 }

 /* ------------------------------ render ------------------------------ */
 const DEC = {hardware: 'HW', software: 'CPU'};
 // One HUD update (2 Hz): places, relayouts if needed and writes every value with its hysteresis grade.
 function render() {
  n++;
  if (n % 4 === 1) place();
  if (layoutDirty) relayout();
  G.tick();
  const x = snapshot(), on = x.on, p = x.p, w = stateWord(), net = x.net;
  // Neural restoration asked for but not drawn (cut by the adaptation or no float targets): a short mark.
  const neuralOff = on && (status.neural === 'cut' || status.neural === 'no-float'), fence = x.gpu === null && x.gpuEst !== null;
  const fenceLabel = status.gpuEstimate?.fenceScope === 'before-final' ? t('fence parcial') : 'fence';
  const overall = G('overall', x.overall), fpsG = G('fps', x.gFpsAny), devG = on && p ? G('dev', x.gDev) : 'none', hitG = on && p ? G('hit', x.gHit) : 'none';
  const totalG = G('total', x.gTotal), missG = G('miss', x.gMiss), warnG = x.warnCount ? G('warn', x.gWarn) : 'none';
  f.dot.set(f.kind === 'full' ? w.grade : fpsG);
  attr(el, 'data-overall', RANK(overall) > 1 ? overall : null);
  put(f.fps, fmtInt(x.fpsAny), fpsG);
  drawSparkline(f.cv, status.intervals, {count: f.spark.count, T: x.T, dim: !on, scale: s, ok: '#ffd666', bad: '#ff7b86'});
  const rate = drops.push(x.fl ? x.fl.dropped : null);
  const gpuG = G('gpu-pct', x.gGpuPct);
  let look = RANK(overall) > 1 || x.warnCount > 0 || neuralOff || [devG, hitG, totalG, fpsG, missG, gpuG].some(v => RANK(v) > 1);
  // GPU load: the whole GPU, or "≈" the treatment's share of the frame time when the system hides it.
  put(f.gpu, x.gpuPct === null ? '—' : (x.gpuPctEst ? '≈' : '') + x.gpuPct + '%', x.gpuPct === null ? 'none' : gpuG);
  if (f.kind !== 'full') {
   // Frame time on screen: mean interval and its deviation (16,7 ±0,5 is a steady 60 FPS).
   const dev = on && p ? '±' + fmt(p.deviationMs, 1) : '';
   if (f.ritDev) { put(f.rit, on && p ? fmt(p.meanMs, 1) : '—', devG); put(f.ritDev, dev, devG); }
   else put(f.rit, on && p ? fmt(p.meanMs, 1) + ' ' + dev : '—', devG);
   put(f.trav, on && p ? String(p.hitches) : '—', hitG);
   put(f.lat, x.lat.total === null ? '—' : fmtInt(x.lat.total), totalG);
   const tag = w.tag || (neuralOff ? 'SEM NEURAL' : '');
   put(f.tag, tag && t(tag), w.tag ? w.grade : 'ok'); off(f.tagEl || f.tag.e, !tag);
   put(f.badge, x.warnCount ? '!' + x.warnCount : '', warnG); off(f.badgeEl || f.badge.e, !x.warnCount);
   // Line 3: at most two alerts, bad ones only, in priority order. An alert needs the bad grade on two
   // ticks to appear and leaves as soon as the value is back to good (never "PERDA 0,0%" in red).
   const alerts = [], add = (key, raw, text) => { if (!f.extra && G(key, raw) === 'bad' && raw !== 'good' && raw !== 'none' && alerts.length < CHIPS) alerts.push(text); };
   if (f.extra) {
    const e = f.extra, flOn = settings.fluidity !== 'off';
    put(e.p95, on && p ? fmtMs(p.p95Ms) : '—', on && p ? G('p95', x.gP95) : 'none');
    for (const r of [...e.descRows, ...e.waitRows]) off(r, !flOn);
    if (flOn) { put(e.desc, num(rate) ? fmtInt(rate) : '—', G('drops', grade('drops', rate))); put(e.wait, x.fl && num(x.fl.extraMs) ? '+' + fmtMs(x.fl.extraMs) : '—', G('wait', x.gWait)); }
    put(e.br, num(net?.bitrateMbps) ? fmt(net.bitrateMbps, 1) : '—', G('bitrate', x.gBitrate));
    put(e.qp, fmtInt(x.qp), G('qp', x.gQp));
    put(e.loss, num(net?.lossPct) ? fmt(net.lossPct, 1) + '%' : '—', G('loss', x.gLoss));
   }
   add('miss', x.gMiss, t('PUL {0}', x.missed));
   add('loss', x.gLoss, t('PERDA {0}%', fmt(net?.lossPct, 1)));
   add('qp', x.gQp, 'QP ' + fmtInt(x.qp));
   add('bitrate', x.gBitrate, fmt(net?.bitrateMbps, 1) + ' Mb/s');
   add('decoder', x.gDecoder, t('DECOD CPU'));
   add('height', x.gHeight, net?.height + 'p');
   add('wait', x.gWait, t('ESP +{0}', fmtInt(x.fl?.extraMs)));
   add('gpu', x.gGpuShow, (x.gpu !== null ? 'GPU ' : 'GPU ≈' + fenceLabel + ' ') + fmt(x.gpuShow, 1));
   for (let i = 0; i < CHIPS; i++) { put(f.chips[i], alerts[i] || '', null); off(f.chipEls[i], !alerts[i]); }
   if (f.l3) off(f.l3, !alerts.length);
   look = look || alerts.length > 0;
  } else {
   put(f.word, t(w.word) + (neuralOff ? ' · ' + t('SEM NEURAL') : ''), neuralOff && w.grade === 'good' ? 'ok' : w.grade === 'good' ? null : w.grade);
   // Measured GPU time of the treatment (GPU timer); without one there is nothing reliable to show.
   put(f.gpuMs, x.gpuMs === null ? '—' : fmt(x.gpuMs, 1), x.gpuMs === null ? 'none' : G('gpu', x.gGpu));
   put(f.mean, on && p ? fmt(p.meanMs, 1) : '—', devG);
   put(f.dev, on && p ? '±' + fmt(p.deviationMs, 1) : '—', devG);
   put(f.p95, on && p ? fmtMs(p.p95Ms) : '—', on && p ? G('p95', x.gP95) : 'none');
   put(f.hit, on && p ? String(p.hitches) : '—', hitG);
   // With direct capture nothing is skipped before the treatment (FLUIDEZ shows "Direta").
   for (const e of f.missParts) off(e, x.direct);
   put(f.miss, x.missed === null ? '—' : String(x.missed), missG);
   const flOn = settings.fluidity !== 'off';
   for (const e of f.descParts) off(e, !flOn);
   if (flOn) put(f.desc, num(rate) ? fmtInt(rate) : '—', G('drops', grade('drops', rate)));
   if (flOn) put(f.wait, x.fl && num(x.fl.extraMs) ? '+' + fmtMs(x.fl.extraMs) + ' ms' : '—', G('wait', x.gWait));
   else put(f.wait, t('desligada'), 'none');
   off(f.capSep, !flOn); off(f.cap.e, !flOn);
   if (flOn) put(f.cap, t(x.direct ? 'Direta' : settings.capture === 'direct' ? 'Direta→vídeo' : 'Vídeo'), x.gCapture === 'ok' ? 'ok' : null);
   put(f.total, x.lat.total === null ? '—' : '≈' + fmtInt(x.lat.total) + ' ms', totalG);
   const l = x.lat, segs = [l.rtt, l.buffer, l.decode, l.gpu, flOn ? l.wait : 0];
   for (let i = 0; i < 5; i++) prop(f.bar.children[i], 'flex-grow', String(num(segs[i]) ? Math.max(0, +segs[i].toFixed(1)) : 0));
   const legend = [[l.rtt, x.gRtt, 'rtt'], [l.buffer, x.gBuf, 'buf'], [l.decode, x.gDec, 'dec'], [x.gpu !== null ? x.gpu : x.gpuEst !== null ? l.gpu : null, x.gGpuShow, x.gpu !== null ? 'gpu' : 'gpu-est'], [x.fl ? x.fl.extraMs : null, x.gWait, 'wait']];
   legend.forEach(([v, gr, k], i) => put(f.leg[i].v, num(v) ? fmtMs(v) : '—', num(v) ? G(k, gr) : 'none'));
   const label = fence ? ' · T≈' + fenceLabel + ' ' : ' · T ';
   if (f.fence !== label) { f.fence = label; f.leg[3].k.textContent = label; }
   off(f.leg[4].k, !flOn); off(f.leg[4].v.e, !flOn);
   const r = on ? /(\d+)\s*×\s*(\d+)\s*→\s*(\d+)\s*×\s*(\d+)/.exec(status.resolution || '') : null, inH = r ? +r[2] : net?.height || null;
   put(f.vin, inH ? inH + 'p' : '—', net?.height ? G('height', x.gHeight) : 'none');
   put(f.vout, r ? r[4] + 'p' : '—', r ? null : 'none');
   put(f.codec, net?.codec ? net.codec.split(' ')[0] : '—', null);
   put(f.dec, net ? DEC[net.decoder] || '—' : '—', G('decoder', x.gDecoder));
   put(f.br, num(net?.bitrateMbps) ? fmt(net.bitrateMbps, 1) : '—', G('bitrate', x.gBitrate));
   put(f.qp, fmtInt(x.qp), G('qp', x.gQp));
   put(f.loss, num(net?.lossPct) ? fmt(net.lossPct, 1) + '%' : '—', G('loss', x.gLoss));
   const first = (status.warnings || []).slice().sort((a, b) => (LEVEL[b.level] || 0) - (LEVEL[a.level] || 0))[0];
   off(f.warn, !first);
   if (first) { put(f.wbadge, x.warnCount > 1 ? '!' + x.warnCount : first.level === 'info' ? 'i' : '!', warnG); put(f.wtext, first.text, warnG); }
  }
  // Calm: after 10 s with everything good and no warning the HUD fades to 60%; anything to look at restores it.
  calm = look || overall !== 'good' ? 0 : calm + 1;
  attr(el, 'data-calm', calm >= 20);
 }

 /* ------------------------------ lifecycle ------------------------------ */
 function loop() {
  loopTimer = 0;
  if (!showing || !el) return;
  loopTimer = setTimeout(loop, STEP);
  try { render(); } catch (error) { console.warn('[BxImageFilter HUD]', error); }
 }
 // Telemetry counts as live while status.net keeps being replaced (once per second).
 function netLive() {
  const net = status.net, now = Date.now();
  if (!net) return false;
  if (net !== lastNet) { lastNet = net; lastNetAt = now; }
  return now - lastNetAt < 4000;
 }
 // Shows the HUD and starts the render loop.
 function show() {
  showing = true;
  clearTimeout(fadeTimer); fadeTimer = 0;
  attr(el, 'data-hiding', null); attr(el, 'data-show', true);
  n = 0; calm = 0;
  clearTimeout(loopTimer); loop();
 }
 // Stops the render loop and fades the HUD out (data-hiding for 160 ms).
 function hide() {
  showing = false;
  clearTimeout(loopTimer); loopTimer = 0;
  attr(el, 'data-calm', null); attr(el, 'data-hiding', true);
  clearTimeout(fadeTimer);
  fadeTimer = setTimeout(() => { fadeTimer = 0; if (!showing && el) { attr(el, 'data-show', null); attr(el, 'data-hiding', null); } }, 160);
 }
 // 1 Hz while the HUD is enabled: shows it while frames are treated or the stream telemetry is live.
 function watch() {
  watchTimer = 0;
  if (!el) return;
  watchTimer = setTimeout(watch, WATCH);
  // play.xbox.com's React hydration can drop nodes appended to <html> at document-start: put the HUD back.
  if (!el.isConnected) { doc.documentElement.append(el); layoutDirty = true; }
  const want = !doc.hidden && (api.active || netLive());
  if (want && !showing) show(); else if (!want && showing) hide();
 }
 // Hides the HUD on a hidden page; when visible again runs watch() at once.
 const onVisibility = () => { if (!el) return; if (doc.hidden) { if (showing) hide(); } else { clearTimeout(watchTimer); watch(); } };
 // Viewport resize: re-read the safe-area insets and relayout on the next render.
 const onResize = () => { safe = null; layoutDirty = true; };
 // HUD scale media query changed: relayout now if showing and redraw the sparkline.
 const onScale = () => { layoutDirty = true; if (showing) { relayout(); if (f) f.cv._bxifSig = null; } };
 // Creates the inert HUD element in <html> and subscribes to visibility, resize, scale and DPR changes.
 function create() {
  el = doc.createElement('div');
  el.className = 'bxif-hud';
  el.setAttribute('aria-hidden', 'true'); el.setAttribute('inert', ''); el.inert = true;
  doc.documentElement.append(el);
  built = ''; layoutDirty = true;
  doc.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('resize', onResize);
  try { mqs = [matchMedia('(min-height:640px)'), matchMedia('(min-height:1000px)')]; for (const m of mqs) m.addEventListener('change', onScale); } catch { mqs = []; }
  dprOff = ui.watchDpr?.(() => { if (f) { f.cv._bxifSig = null; sizeSpark(); } }) || null;
 }
 // Stops every timer, removes the listeners and the HUD element.
 function teardown() {
  clearTimeout(watchTimer); clearTimeout(loopTimer); clearTimeout(fadeTimer); watchTimer = loopTimer = fadeTimer = 0;
  showing = false;
  if (!el) return;
  doc.removeEventListener('visibilitychange', onVisibility);
  window.removeEventListener('resize', onResize);
  for (const m of mqs) { try { m.removeEventListener('change', onScale); } catch {} }
  mqs = []; dprOff?.(); dprOff = null;
  el.remove(); el = null; f = null; built = '';
 }
 // Re-reads settings.hud / hudPosition: builds, rebuilds or removes the HUD and renders at once.
 function update() {
  if (settings.hud !== 'compact' && settings.hud !== 'full') { teardown(); return; }
  ensureStyle('hud', CSS);
  if (!el) create();
  layoutDirty = true;
  if (showing) { n = 0; render(); }
  clearTimeout(watchTimer); watch();
 }
 window.addEventListener('pagehide', teardown);
 window.addEventListener('pageshow', e => { if (e.persisted) update(); });
 api.hud = {update, timers: () => (watchTimer ? 1 : 0) + (loopTimer ? 1 : 0) + (fadeTimer ? 1 : 0), get element() { return el; }};
 // At document-start (Android app) <head> does not exist yet: a <style> or the HUD put in <html> before it breaks
 // React's hydration on play.xbox.com, and the site's dialogs (Xbox button guide) stop opening.
 if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', update, {once: true}); else update();
})();

// play.xbox.com host, part 2: binds the treatment straight to the stream's <video>.
// The new site (React Router, WebRtcStreamV1) creates one <video> inside div[data-testid=media-container]
// and sets srcObject to the WebRTC MediaStream on ontrack (docs/play-xbox-com.md). Nothing in the
// site's code is changed: a WebGL2 canvas is placed over that video and the video is made transparent,
// so focus, pointer and keyboard input still reach the site's own element.
(() => {
 if (window.top !== window) return;
 const api = window.BxImageFilter;
 const t = globalThis.BxI18n?.t || ((s, ...a) => s.replace(/\{(\d)\}/g, (m, i) => a[i] ?? m));
 const CSS = `
video.bxif-play-source{opacity:0 !important}
canvas.bxif-play-canvas{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none;background:#000;z-index:0}
.bxif-play-launch{position:fixed;left:0;top:0;z-index:2147483646;width:44px;height:44px;border:0;border-radius:50%;background:none;
 display:block;cursor:pointer;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent;
 transition:opacity .25s,left .2s,top .2s;opacity:.95;padding:0;margin:0;box-sizing:border-box;filter:drop-shadow(0 1px 3px rgba(0,0,0,.6))}
.bxif-play-launch svg{width:100%;height:100%;display:block;pointer-events:none}
.bxif-play-launch[data-drag]{transition:none;opacity:1;cursor:grabbing}
.bxif-play-launch[data-idle]{opacity:0;pointer-events:none}
.bxif-play-launch:focus{outline:none}
.bxif-play-launch:focus-visible{outline:2px solid #5DCAA5;outline-offset:2px}
.bxif-play-name{display:inline-flex;align-items:center;gap:8px}
.bxif-play-name svg{width:22px;height:22px;flex:none}
.bxif-play-backdrop{position:fixed;inset:0;z-index:2147483645;background:transparent;touch-action:none}
.bxif-play-backdrop[hidden]{display:none}
.bxif-play-dialog{position:fixed;top:0;right:0;bottom:0;z-index:2147483647;width:min(440px,100vw);box-sizing:border-box;
 overflow:auto;padding:12px 16px;background:rgba(18,20,24,.96);color:#fff;box-shadow:-4px 0 24px rgba(0,0,0,.5)}
.bxif-play-dialog[hidden]{display:none}
.bxif-play-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font:600 15px Bahnschrift,Arial,Roboto,sans-serif}
.bxif-play-diag{margin:8px 0 4px;padding:8px 10px;border-radius:6px;background:#22262e;font:12px/1.4 Bahnschrift,Arial,Roboto,sans-serif;color:#cfd3da;white-space:pre-line;user-select:text}
.bxif-play-diag[data-state=active]{border-left:3px solid #04b358}
.bxif-play-diag[data-state=waiting]{border-left:3px solid #c1a404}
.bxif-play-diag[data-state=error]{border-left:3px solid #c10404}
.bxif-play-head button{border:0;border-radius:6px;background:#2a2e36;color:#fff;font:600 13px Bahnschrift,Arial,Roboto,sans-serif;padding:8px 12px;cursor:pointer}`;
 // Only a live WebRTC video track: trailers and hero videos on the new site use src, not srcObject.
 function isStream(video) {
  const stream = video.srcObject;
  if (!(typeof MediaStream === 'function' && stream instanceof MediaStream)) return false;
  return stream.getVideoTracks().some(t => t.readyState === 'live') && video.isConnected;
 }
 // The stream's <video>: inside the media container first, else any video with a live WebRTC track.
 function findStream() {
  const inContainer = document.querySelectorAll('[data-testid="media-container"] video');
  for (const v of inContainer) if (isStream(v)) return v;
  // Fallback if the container's test id changes: any video playing a WebRTC track.
  for (const v of document.getElementsByTagName('video')) if (isStream(v)) return v;
  return null;
 }
 let player = null, starting = null, style = null;
 // Adds the host's <style> unless it is still in the document (hydration may drop it).
 function ensureStyle() {
  if (style?.isConnected) return;
  style = document.createElement('style');style.id = 'bxif-play-style';style.textContent = CSS;
  (document.head || document.documentElement).append(style);
 }
 // Starts a WebGL2Player over video; without a GL context the video stays visible, else it is hidden.
 async function attach(video) {
  ensureStyle();
  const parent = video.parentElement;
  if (parent && getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
  const p = new WebGL2Player(video);
  p.$canvas.classList.add('bxif-play-canvas');
  p.$canvas.setAttribute('aria-hidden', 'true');
  starting = p;
  try { await p.init(); } catch (error) { console.warn('[BxImageFilter] play.xbox.com', error); }
  if (starting !== p) return;
  starting = null;
  // Without a context the original video stays visible.
  if (!p.gl) { p.destroy(); return; }
  player = p;
  video.classList.add('bxif-play-source');
  setStreaming(true);
 }
 // Destroys the current or starting player, shows the original video again and leaves the streaming state.
 function detach() {
  const p = player || starting;
  player = starting = null;
  if (!p) return;
  p.$video?.classList.remove('bxif-play-source');
  try { p.destroy(); } catch (error) { console.warn('[BxImageFilter] play.xbox.com', error); }
  setStreaming(false);
 }
 // srcObject changes fire no DOM mutation: a light check once a second (and on DOM changes) follows the
 // video from creation to teardown, including a reconnect that replaces it.
 function scan() {
  ensureUi();
  const current = player || starting;
  if (current) {
   const v = current.$video;
   if (!isStream(v) || findStream() !== v) detach(); else return;
  }
  const video = findStream();
  if (video && video.videoWidth > 0) attach(video);
  else if (video && !video.bxifWaiting) {
   video.bxifWaiting = true;
   video.addEventListener('loadeddata', () => { video.bxifWaiting = false; scan(); }, {once: true});
  }
 }
 let scanQueued = false;
 // While a player runs, the site's UI mutates often: the 1 s check alone notices the teardown.
 function queueScan() { if (scanQueued || player) return; scanQueued = true; requestAnimationFrame(() => { scanQueued = false; scan(); }); }
 // What the script sees, shown at the top of the panel: tells "not running" apart from "no stream found".
 function diagnosis() {
  const videos = [...document.getElementsByTagName('video')], webrtc = videos.filter(isStream).length;
  const version = (globalThis.BxBuild?.version || '').split('imagefilter.')[1] || '?', lines = [t('Script ativo em {0} ({1} v{2}, sem Better xCloud)', location.hostname, NAME, version)];
  let state = 'waiting';
  if (player) {
   const s = api.status;
   if (s.mode === 'error') { state = 'error'; lines.push(t('Erro no tratamento: {0}', s.error || t('desconhecido'))); }
   else { state = 'active'; lines.push(t('Tratamento ligado ao vídeo do jogo: {0} ({1})', s.resolution || t('aguardando quadro'), s.mode)); }
  } else if (starting) lines.push(t('Stream encontrado: iniciando WebGL2…'));
  else if (webrtc) lines.push(t('Stream encontrado: aguardando o primeiro quadro.'));
  else lines.push(t('Nenhum jogo em andamento. Vídeos na página: {0}, com stream WebRTC: {1}.', videos.length, webrtc));
  if (status0.webgl === false) { state = 'error'; lines.push(t('WebGL2 indisponível neste navegador.')); }
  return {state, text: lines.join('\n')};
 }
 // WebGL2 support, probed once when the panel first shows the diagnosis (not on every page load).
 const status0 = {get webgl() {
  if (this.probed === undefined) {
   try { const gl = document.createElement('canvas').getContext('webgl2'); this.probed = !!gl; gl?.getExtension('WEBGL_lose_context')?.loseContext(); }
   catch { this.probed = false; }
  }
  return this.probed;
 }};
 // Refreshes the panel's diagnosis text and state while the panel is open.
 function showDiagnosis() {
  if (!diag || dialog.hidden) return;
  const d = diagnosis();
  if (diag.textContent !== d.text) diag.textContent = d.text;
  diag.dataset.state = d.state;
 }
 // Panel widget: always on play.xbox.com, so the script is visibly running. A round button the user drags
 // anywhere; on release it snaps to the nearest side edge (inside the safe area) and the spot is saved. Until
 // it is moved: bottom right while browsing, top left during a game. Hidden after a few seconds without the
 // pointer while streaming. Also Alt+Shift+F.
 const NAME = 'xCloud Enhanced', SIZE = 44, EDGE = 12, DRAG = 8, POS_KEY = 'BxImageFilter.play.widget.v1';
 // The site's own header row (Xbox/stream menu at the top left; search, profile... at the top right) sits in
 // the top ~64 px: the widget is never placed there, or it covers the button that leaves the game.
 const TOP_BAND = 64;
 // Icon chosen by the user (48x48, its own dark translucent disc): a white cloud with a dark controller, white
 // d-pad and one teal button. This is the simplified variant (one dot, thicker d-pad) for <= 44 px; the full
 // one has four teal dots.
 const ICON = '<svg viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><circle cx="24" cy="24" r="23" fill="#0d0f12" fill-opacity=".8" stroke="#fff" stroke-opacity=".2"/>'
  + '<path d="M13 36h21a8.5 8.5 0 0 0 1.4-16.9A11.5 11.5 0 0 0 13.9 16.9 9.5 9.5 0 0 0 13 36z" fill="#fff"/>'
  + '<path d="M18.4 21.6h11.2c2.1 0 3.8 1.4 4.3 3.4l1.3 5.3c.5 1.9-1.8 3.2-3.2 1.9l-2.4-2.4h-11.2l-2.4 2.4c-1.4 1.3-3.7 0-3.2-1.9l1.3-5.3c.5-2 2.2-3.4 4.3-3.4z" fill="#0d0f12"/>'
  + '<path d="M18.5 24.3v3.6M16.7 26.1h3.6" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/><circle cx="29.8" cy="26.1" r="1.6" fill="#5DCAA5"/></svg>';
 // v limited to [lo, hi].
 const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
 // Free area for the widget's top left corner in a viewport (vw x vh) with safe-area insets.
 function bounds(vw, vh, inset) {
  const x0 = inset.left + EDGE, y0 = inset.top + EDGE;
  return {x0, y0, x1: Math.max(x0, vw - inset.right - EDGE - SIZE), y1: Math.max(y0, vh - inset.bottom - EDGE - SIZE)};
 }
 // A saved spot {side: 'left'|'right', y: 0 (top) to 1 (bottom)} as pixels: relative, so it survives rotation.
 function place(pos, vw, vh, inset) {
  const b = bounds(vw, vh, inset);
  const y = Math.round(b.y0 + clamp(+pos.y || 0, 0, 1) * (b.y1 - b.y0));
  return {x: pos.side === 'left' ? b.x0 : b.x1, y: Math.min(Math.max(y, TOP_BAND), b.y1)};
 }
 // Until the user moves it: bottom right while browsing; right edge, about a third down, during a game (clear of
 // the site's menu button at the top left and of the touch controls at the bottom).
 const home = on => on ? {side: 'right', y: .35} : {side: 'right', y: 1};
 // Where a widget released at (x, y) settles: the nearest side edge, at the same height.
 function snap(x, y, vw, vh, inset) {
  const b = bounds(vw, vh, inset);
  return {side: x + SIZE / 2 < vw / 2 ? 'left' : 'right', y: b.y1 > b.y0 ? Math.round(clamp((y - b.y0) / (b.y1 - b.y0), 0, 1) * 1e4) / 1e4 : 0};
 }
 // Saved widget position {side, y 0-1} from localStorage, or null when absent or invalid.
 function loadPos() {
  try {
   const p = JSON.parse(localStorage.getItem(POS_KEY));
   if (p && (p.side === 'left' || p.side === 'right') && Number.isFinite(p.y)) return {side: p.side, y: clamp(p.y, 0, 1)};
  } catch {}
  return null;
 }
 // Stores the widget position; storage errors are ignored.
 function savePos(p) { try { localStorage.setItem(POS_KEY, JSON.stringify(p)); } catch {} }
 let launcher = null, dialog = null, backdrop = null, body = null, diag = null, idleTimer = 0, streaming = false;
 let saved = loadPos(), safe = null, at = {x: 0, y: 0}, press = null, dragged = false, dragTimer = 0, outside = null, backdropTimer = 0;
 // Safe-area insets (notch/cutout) from a probe, read once and again after a resize.
 function readSafe() {
  if (safe) return safe;
  safe = {top: 0, right: 0, bottom: 0, left: 0};
  try {
   const p = document.createElement('div');
   p.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
   document.documentElement.append(p);
   const cs = getComputedStyle(p);
   safe = {top: parseFloat(cs.paddingTop) || 0, right: parseFloat(cs.paddingRight) || 0, bottom: parseFloat(cs.paddingBottom) || 0, left: parseFloat(cs.paddingLeft) || 0};
   p.remove();
  } catch {}
  return safe;
 }
 // [width, height] of the viewport in CSS px.
 const viewport = () => [window.innerWidth || document.documentElement.clientWidth || 0, window.innerHeight || document.documentElement.clientHeight || 0];
 // Places the launcher widget at (x, y) px and remembers it in at.
 function moveTo(x, y) { at = {x, y}; launcher.style.left = x + 'px'; launcher.style.top = y + 'px'; }
 // Saved spot, else the default for the state; recomputed after a resize or rotation, so it stays on screen.
 function layout() {
  if (!launcher || press?.drag) return;
  const [vw, vh] = viewport(), p = place(saved || home(streaming), vw, vh, readSafe());
  moveTo(p.x, p.y);
 }
 // Re-reads the safe-area insets and repositions the widget.
 function onResize() { safe = null; layout(); }
 // Tap toggles the panel; a move past DRAG px is a drag and never toggles it. The widget's pointer events stop
 // here, so the site never sees a touch on it.
 function onDown(e) {
  e.stopPropagation();
  if (press || (e.button || 0) !== 0) return;
  dragged = false;
  press = {id: e.pointerId, x0: e.clientX, y0: e.clientY, left: at.x, top: at.y, drag: false};
  try { launcher.setPointerCapture(e.pointerId); } catch {}
 }
 // Drags the widget once the pointer moved DRAG px, clamped to the allowed bounds.
 function onMove(e) {
  e.stopPropagation();
  if (!press || e.pointerId !== press.id) return;
  const dx = e.clientX - press.x0, dy = e.clientY - press.y0;
  if (!press.drag && Math.hypot(dx, dy) < DRAG) return;
  if (!press.drag) { press.drag = true; launcher.setAttribute('data-drag', ''); }
  wake();
  const [vw, vh] = viewport(), b = bounds(vw, vh, readSafe());
  moveTo(clamp(press.left + dx, b.x0, b.x1), clamp(press.top + dy, b.y0, b.y1));
 }
 // Ends a press; after a drag snaps the widget to the nearest side and saves the spot.
 function onUp(e) {
  e.stopPropagation();
  if (!press || e.pointerId !== press.id) return;
  const p = press;press = null;
  try { launcher.releasePointerCapture(e.pointerId); } catch {}
  if (!p.drag) return;
  launcher.removeAttribute('data-drag');
  const [vw, vh] = viewport();
  saved = snap(at.x, at.y, vw, vh, readSafe());savePos(saved);layout();
  // The click that may follow the release is not a tap.
  dragged = true;clearTimeout(dragTimer);dragTimer = setTimeout(() => { dragged = false; }, 400);
 }
 // Close by tapping outside: while the panel is open a transparent layer covers the page under it (the widget
 // stays above it). A press that starts and ends on that layer closes the panel; every event on it stops there,
 // so the tap never reaches the game. The layer outlives the panel for a moment, to also catch the mouse/click
 // events the browser sends after the touch.
 function onBackdrop(e) {
  e.stopPropagation();
  if (e.cancelable && e.type !== 'pointermove') e.preventDefault();
  if (e.type === 'pointerdown') outside = e.pointerId;
  else if (e.type === 'pointercancel') outside = null;
  else if (e.type === 'pointerup' && outside === e.pointerId) { outside = null; if (!dialog.hidden) toggle(false, true); }
 }
 // Creates the launcher, the backdrop and the panel dialog once, with their pointer and key handlers.
 function build() {
  if (launcher) return;
  ensureStyle();
  launcher = document.createElement('button');
  launcher.type = 'button';launcher.className = 'bxif-play-launch';launcher.innerHTML = ICON;
  launcher.title = NAME + ' (Alt+Shift+F)';launcher.setAttribute('aria-label', NAME);launcher.setAttribute('aria-expanded', 'false');
  launcher.addEventListener('pointerdown', onDown);
  launcher.addEventListener('pointermove', onMove);
  launcher.addEventListener('pointerup', onUp);
  launcher.addEventListener('pointercancel', onUp);
  launcher.addEventListener('click', e => { e.stopPropagation(); if (dragged) { dragged = false; return; } toggle(); });
  backdrop = document.createElement('div');
  backdrop.className = 'bxif-play-backdrop';backdrop.hidden = true;backdrop.setAttribute('aria-hidden', 'true');
  for (const name of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'touchstart', 'touchmove', 'touchend', 'wheel'])
   backdrop.addEventListener(name, onBackdrop, {passive: false});
  dialog = document.createElement('div');
  dialog.className = 'bxif-play-dialog';dialog.hidden = true;
  dialog.setAttribute('role', 'dialog');dialog.setAttribute('aria-label', NAME);
  const head = document.createElement('div'), title = document.createElement('span'), close = document.createElement('button');
  head.className = 'bxif-play-head';title.className = 'bxif-play-name';title.innerHTML = ICON;title.append(NAME);
  close.type = 'button';close.textContent = t('Fechar');close.addEventListener('click', () => toggle(false));
  head.append(title, close);
  diag = document.createElement('div');diag.className = 'bxif-play-diag';
  body = document.createElement('div');
  dialog.append(head, diag, body);
  // Keys typed in the panel are not game input.
  for (const name of ['keydown', 'keyup', 'keypress']) dialog.addEventListener(name, e => { if (e.key === 'Escape' && name === 'keydown') toggle(false); e.stopPropagation(); });
  document.body.append(backdrop, launcher, dialog);
  layout();
 }
 // React hydration of the whole document can drop nodes it did not render: put them back.
 function ensureUi() {
  if (!document.body) return;
  ensureStyle();
  build();
  if (!launcher.isConnected || !dialog.isConnected || !backdrop.isConnected) document.body.append(backdrop, launcher, dialog);
  showDiagnosis();
 }
 // Opens or closes the panel; fromOutside keeps the backdrop briefly to swallow the tap's trailing events.
 function toggle(open = dialog?.hidden ?? true, fromOutside = false) {
  build();
  // The panel sets api.panelOpen itself while it is on screen (IntersectionObserver).
  dialog.hidden = !open;
  launcher.setAttribute('aria-expanded', String(open));
  clearTimeout(backdropTimer);outside = null;
  if (open || !fromOutside) backdrop.hidden = !open;
  else backdropTimer = setTimeout(() => { if (dialog.hidden) backdrop.hidden = true; }, 350);
  if (open) { showDiagnosis(); api.mountControls(body); dialog.querySelector('button')?.focus(); }
  else { (player?.$video || launcher).focus?.({preventScroll: true}); wake(); }
 }
 // Marks whether a stream is treated: widget state and spot, idle timer and diagnosis follow it.
 function setStreaming(on) {
  streaming = on;
  if (!document.body) return;
  ensureUi();
  launcher.toggleAttribute('data-stream', on);
  layout();
  if (!on) { clearTimeout(idleTimer); launcher.removeAttribute('data-idle'); } else wake();
  showDiagnosis();
 }
 // Shows the widget again; while streaming it hides after 4 s idle with the panel closed.
 function wake() {
  if (!launcher) return;
  launcher.removeAttribute('data-idle');
  clearTimeout(idleTimer);
  if (streaming) idleTimer = setTimeout(() => { if (streaming && dialog.hidden && !press) launcher.setAttribute('data-idle', ''); }, 4000);
 }
 window.addEventListener('pointermove', wake, {passive: true, capture: true});
 window.addEventListener('pointerdown', wake, {passive: true, capture: true});
 window.addEventListener('resize', onResize);
 window.addEventListener('orientationchange', onResize);
 window.visualViewport?.addEventListener('resize', onResize);
 window.addEventListener('keydown', e => {
  if (e.altKey && e.shiftKey && (e.code === 'KeyF' || e.key === 'F' || e.key === 'f')) { e.preventDefault(); e.stopPropagation(); toggle(); }
  // Esc closes the panel even when the focus is outside it (e.g. on the widget).
  else if (e.key === 'Escape' && dialog && !dialog.hidden && !dialog.contains(e.target)) { e.preventDefault(); e.stopPropagation(); toggle(false); }
 }, true);
 let observer = null, timer = 0;
 // Watches the DOM and scans every second for the stream's video.
 function start() {
  if (!document.documentElement) return;
  observer ??= new MutationObserver(queueScan);
  observer.observe(document.documentElement, {childList: true, subtree: true});
  clearInterval(timer);timer = setInterval(scan, 1000);
  scan();
 }
 window.addEventListener('pagehide', () => { clearInterval(timer);timer = 0;observer?.disconnect();detach(); });
 window.addEventListener('pageshow', e => { if (e.persisted) start(); });
 if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, {once: true}); else start();
 // Test hook: the current player (null when none).
 api.playHost = {player: () => player, scan, diagnosis, toggle, widget: {bounds, place, snap, home, band: TOP_BAND, key: POS_KEY, at: () => ({...at}), saved: () => saved && {...saved}}};
})();
