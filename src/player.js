// Canvas player: a WebGL2 canvas drawn after the stream's <video>, one draw per decoded frame.
// Rewritten from Better xCloud 6.7.12's BaseCanvasPlayer/WebGL2Player by redphx (MIT). image-filter.js wraps
// setupShaders/updateFrame/destroy to run the treatment; the program here is only the untreated fallback.
class BaseCanvasPlayer {
 // Creates the canvas right after $video, sized to the video, and picks the per-frame callback.
 constructor(playerType, $video, logTag) {
  this.playerType = playerType;this.$video = $video;this.logTag = logTag;
  this.isStopped = false;this.targetFps = 60;this.frameInterval = 0;this.bxNextFrameAt = null;this.animFrameId = null;
  const $canvas = document.createElement('canvas');
  $canvas.width = $video.videoWidth;$canvas.height = $video.videoHeight;
  this.$canvas = $canvas;$video.insertAdjacentElement('afterend', $canvas);
  // requestVideoFrameCallback draws once per decoded frame; rAF where it does not exist.
  this.rvfc = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
  this.frameCallback = this.rvfc ? $video.requestVideoFrameCallback.bind($video) : window.requestAnimationFrame.bind(window);
  this.boundDrawFrame = this.drawFrame.bind(this);
 }
 // Compiles the shaders, then starts the draw loop.
 async init() { await this.setupShaders();this.setupRendering(); }
 // Caps the drawn frame rate (60 or more: every frame; 0: none) and forgets the previous deadline.
 setTargetFps(target) { this.targetFps = target;this.frameInterval = target > 0 ? 1000 / target : 0;this.bxNextFrameAt = null; }
 // Whether this frame is drawn under the cap: deadlines advance by one interval, so the average holds without drift.
 shouldDraw() {
  if (this.targetFps >= 60) return true;
  if (this.targetFps <= 0) return false;
  const now = performance.now(), interval = this.frameInterval;
  if (this.bxNextFrameAt == null || now - this.bxNextFrameAt > interval) {
   // Start immediately, and discard old deadlines after a long interruption.
   this.bxNextFrameAt = now + interval;
   return true;
  }
  // A small scheduling tolerance accepts early callbacks without moving the next deadline.
  if (now < this.bxNextFrameAt - 2) return false;
  this.bxNextFrameAt += interval;
  return true;
 }
 // Per-frame callback: schedules the next one, then draws when the cap allows.
 drawFrame() {
  if (this.isStopped) return;
  this.animFrameId = this.frameCallback(this.boundDrawFrame);
  if (this.shouldDraw()) this.updateFrame();
 }
 // Starts the per-frame loop.
 setupRendering() { this.animFrameId = this.frameCallback(this.boundDrawFrame); }
 // Stops the loop and removes the canvas. playerType resets so a new session builds a new player.
 destroy() {
  this.isStopped = true;
  if (this.animFrameId) {
   if (this.rvfc) this.$video.cancelVideoFrameCallback(this.animFrameId);else cancelAnimationFrame(this.animFrameId);
   this.animFrameId = null;
  }
  if (this.$canvas.isConnected) this.$canvas.remove();
  this.$canvas.width = 1;this.$canvas.height = 1;
  this.playerType = 'default';
 }
}
class WebGL2Player extends BaseCanvasPlayer {
 // A WebGL2 player over $video; the context is created by setupShaders.
 constructor($video) { super('webgl2', $video, 'WebGL2Player');this.gl = null;this.program = null;this.resources = []; }
 // Sets the canvas size uniform of the copy program (bound by the caller).
 updateCanvas() { this.gl.uniform2f(this.gl.getUniformLocation(this.program, 'iResolution'), this.$canvas.width, this.$canvas.height); }
 // Uploads the current video frame and draws it untreated.
 updateFrame() { const gl = this.gl;gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, this.$video);gl.drawArrays(gl.TRIANGLES, 0, 3); }
 // Creates the context (attributes fixed for the canvas lifetime), the copy program, the full-screen triangle and the video texture.
 async setupShaders() {
  const gl = this.$canvas.getContext('webgl2', {antialias: !1, alpha: !1, depth: !1, preserveDrawingBuffer: !1, stencil: !1, desynchronized: globalThis.BxImageFilter?.settings?.desynchronized === !0, powerPreference: 'default'});
  this.gl = gl;
  if (!gl) return;
  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  const shader = (type, text) => { const s = gl.createShader(type);gl.shaderSource(s, text);gl.compileShader(s);this.resources.push(s);return s; };
  const vs = shader(gl.VERTEX_SHADER, '#version 300 es\nin vec4 position;void main(){gl_Position=position;}');
  const fs = shader(gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float;uniform sampler2D data;uniform vec2 iResolution;out vec4 fragColor;\nvoid main(){fragColor=vec4(texture(data,gl_FragCoord.xy/iResolution).rgb,1.0);}');
  const program = this.program = gl.createProgram();this.resources.push(program);
  gl.attachShader(program, vs);gl.attachShader(program, fs);gl.linkProgram(program);gl.useProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) console.error('[BxImageFilter] copy program:', gl.getProgramInfoLog(program), gl.getShaderInfoLog(fs));
  this.updateCanvas();
  const buffer = gl.createBuffer();this.resources.push(buffer);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const texture = gl.createTexture();this.resources.push(texture);
  gl.bindTexture(gl.TEXTURE_2D, texture);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  gl.uniform1i(gl.getUniformLocation(program, 'data'), 0);gl.activeTexture(gl.TEXTURE0);
 }
 // Stops the player, then frees the GL resources and the context.
 destroy() {
  super.destroy();
  const gl = this.gl;if (!gl) return;
  gl.getExtension('WEBGL_lose_context')?.loseContext();gl.useProgram(null);
  for (const r of this.resources) {
   if (r instanceof WebGLProgram) gl.deleteProgram(r);else if (r instanceof WebGLShader) gl.deleteShader(r);
   else if (r instanceof WebGLTexture) gl.deleteTexture(r);else if (r instanceof WebGLBuffer) gl.deleteBuffer(r);
  }
  this.gl = null;
 }
}
