package app.vibeanywhere.android;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ImageFormat;
import android.graphics.Paint;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Size;
import android.view.Gravity;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.Arrays;

public final class QrScanActivity extends Activity implements SurfaceHolder.Callback {
    private static final int ASK_CAMERA = 1;
    private final String FAILED = Ui.text("无法使用相机，请关闭其他相机应用后重试，或粘贴电脑端的连接配置。");
    private final Handler main = new Handler(Looper.getMainLooper());
    private CameraManager manager;
    private String cameraId;
    private Size size;
    private int sensorRotation;
    private int focusMode = CaptureRequest.CONTROL_AF_MODE_OFF;
    private SurfaceView preview;
    private boolean resumed;
    private boolean ready;
    private boolean opening;
    private int generation;
    private CameraDevice camera;
    private ImageReader reader;
    private HandlerThread decoder;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            prepare();
        } else if (state == null) {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, ASK_CAMERA);
        } else fail(Ui.text("相机权限已失效，请重新扫码或粘贴电脑端的连接配置。"));
    }

    @Override public void onRequestPermissionsResult(int request, String[] names, int[] grants) {
        super.onRequestPermissionsResult(request, names, grants);
        if (request != ASK_CAMERA || isFinishing() || isDestroyed()) return;
        if (grants.length == 0 || grants[0] != PackageManager.PERMISSION_GRANTED) {
            fail(Ui.text("未获得相机权限，可以粘贴电脑端的连接配置。"));
        } else if (preview == null) prepare();
    }

    private void prepare() {
        manager = getSystemService(CameraManager.class);
        try {
            if (manager == null || !chooseCamera()) {
                fail(Ui.text("未找到可用的相机，可以粘贴电脑端的连接配置。"));
                return;
            }
        } catch (CameraAccessException | RuntimeException error) {
            fail(FAILED);
            return;
        }
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.WHITE);
        root.setFitsSystemWindows(true);
        TextView title = label(Ui.text("扫码添加连接"), 18);
        title.setPadding(0, dp(14), 0, dp(14));
        root.addView(title);
        FrameLayout finder = new FrameLayout(this);
        finder.setBackgroundColor(Color.BLACK);
        preview = new SurfaceView(this);
        preview.getHolder().setFixedSize(size.getWidth(), size.getHeight());
        preview.getHolder().addCallback(this);
        preview.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            // SurfaceView rotates the buffer for us. Undo aspect distortion
            // with a centered crop, leaving the QR finder square undistorted.
            if (r <= l || b <= t || v.getDisplay() == null) return;
            boolean swap = (sensorRotation + v.getDisplay().getRotation() * 90) % 180 != 0;
            float aspect = (float) size.getWidth() / size.getHeight();
            float ratio = (swap ? 1f / aspect : aspect) * (b - t) / (r - l);
            v.setScaleX(Math.max(1f, ratio));
            v.setScaleY(Math.max(1f, 1f / ratio));
        });
        finder.addView(preview);
        finder.addView(new View(this) {
            final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
            @Override protected void onDraw(Canvas canvas) {
                float half = Math.min(getWidth(), getHeight()) * .41f;
                canvas.translate(getWidth() / 2f, getHeight() / 2f);
                paint.setColor(Color.WHITE);
                paint.setStrokeWidth(dp(3));
                paint.setShadowLayer(dp(3), 0, 0, Color.BLACK);
                for (int i = 0; i < 4; i++) {
                    canvas.drawLine(-half, -half, -half + dp(25), -half, paint);
                    canvas.drawLine(-half, -half, -half, -half + dp(25), paint);
                    canvas.rotate(90);
                }
            }
        });
        root.addView(finder, new LinearLayout.LayoutParams(-1, 0, 1));
        TextView help = label(Ui.text("将自己电脑上的连接二维码放入框内\n扫码后可核对主机信息"), 15);
        help.setPadding(dp(16), dp(14), dp(16), dp(8));
        root.addView(help);
        Button cancel = new Button(this, null, android.R.attr.borderlessButtonStyle);
        cancel.setText(Ui.text("取消扫描"));
        cancel.setTextColor(0xff3159cc);
        cancel.setOnClickListener(v -> finish());
        root.addView(cancel, new LinearLayout.LayoutParams(-1, dp(54)));
        setContentView(root);
    }

    private TextView label(String text, int sizeSp) {
        TextView view = new TextView(this);
        view.setGravity(Gravity.CENTER);
        view.setTextColor(0xff16223b);
        view.setTextSize(sizeSp);
        view.setText(text);
        return view;
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private boolean chooseCamera() throws CameraAccessException {
        for (String id : manager.getCameraIdList()) {
            CameraCharacteristics info = manager.getCameraCharacteristics(id);
            StreamConfigurationMap map = info.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
            if (map == null) continue;
            Size[] yuv = map.getOutputSizes(ImageFormat.YUV_420_888);
            Size[] display = map.getOutputSizes(SurfaceHolder.class);
            if (yuv == null || display == null) continue;
            Size best = null;
            // Request a shared preview-size stream combination, including on
            // LEGACY hardware. The square decoder crop benefits from extra rows.
            for (Size s : yuv) {
                if (s.getWidth() > 1280 || s.getHeight() > 960 || !Arrays.asList(display).contains(s)) continue;
                if (best == null || s.getWidth() * s.getHeight() > best.getWidth() * best.getHeight()) best = s;
            }
            if (best == null) continue;
            cameraId = id;
            size = best;
            Integer orientation = info.get(CameraCharacteristics.SENSOR_ORIENTATION);
            sensorRotation = orientation == null ? 0 : orientation;
            focusMode = CaptureRequest.CONTROL_AF_MODE_OFF;
            int[] modes = info.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES);
            if (modes != null) for (int mode : modes) {
                if (mode == CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO) focusMode = mode;
                if (mode == CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE) {
                    focusMode = mode;
                    break;
                }
            }
            if (Integer.valueOf(CameraCharacteristics.LENS_FACING_BACK).equals(
                    info.get(CameraCharacteristics.LENS_FACING))) break;
        }
        return cameraId != null;
    }

    @Override public void surfaceCreated(SurfaceHolder holder) {}
    @Override public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        ready = holder.getSurface().isValid();
        if (ready) open();
        else closeCamera();
    }
    @Override public void surfaceDestroyed(SurfaceHolder holder) {
        ready = false;
        closeCamera();
    }
    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        open();
    }
    @Override protected void onPause() {
        resumed = false;
        closeCamera();
        super.onPause();
    }

    private void open() {
        if (!ready || !resumed || opening || isFinishing()) return;
        opening = true;
        int id = ++generation;
        try {
            manager.openCamera(cameraId, new CameraDevice.StateCallback() {
                @Override public void onOpened(CameraDevice device) {
                    if (generation != id) {
                        device.close();
                        return;
                    }
                    camera = device;
                    startPreview(id);
                }
                @Override public void onDisconnected(CameraDevice device) {
                    device.close();
                    if (generation == id) fail(FAILED);
                }
                @Override public void onError(CameraDevice device, int code) { onDisconnected(device); }
            }, main);
        } catch (CameraAccessException | RuntimeException error) {
            fail(FAILED);
        }
    }

    @SuppressWarnings("deprecation")
    private void startPreview(int id) {
        try {
            reader = ImageReader.newInstance(size.getWidth(), size.getHeight(), ImageFormat.YUV_420_888, 2);
            decoder = new HandlerThread("VibeQr");
            decoder.start();
            reader.setOnImageAvailableListener(new Frames(id), new Handler(decoder.getLooper()));
            Surface display = preview.getHolder().getSurface();
            Surface frames = reader.getSurface();
            CaptureRequest.Builder request = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            request.addTarget(display);
            request.addTarget(frames);
            if (focusMode != CaptureRequest.CONTROL_AF_MODE_OFF)
                request.set(CaptureRequest.CONTROL_AF_MODE, focusMode);
            camera.createCaptureSession(Arrays.asList(display, frames), new CameraCaptureSession.StateCallback() {
                @Override public void onConfigured(CameraCaptureSession session) {
                    if (generation != id) {
                        session.close();
                        return;
                    }
                    try {
                        session.setRepeatingRequest(request.build(), null, main);
                    } catch (CameraAccessException | RuntimeException error) {
                        fail(FAILED);
                    }
                }
                @Override public void onConfigureFailed(CameraCaptureSession session) {
                    if (generation == id) fail(FAILED);
                }
            }, main);
        } catch (CameraAccessException | RuntimeException error) {
            fail(FAILED);
        }
    }

    private final class Frames implements ImageReader.OnImageAvailableListener {
        private final QrDecoder qr = new QrDecoder();
        private final int id;
        private long nextFrame;
        Frames(int generation) { id = generation; }

        @Override public void onImageAvailable(ImageReader source) {
            try (Image image = source.acquireLatestImage()) {
                long now = SystemClock.elapsedRealtime();
                if (image == null || now < nextFrame) return;
                nextFrame = now + 125;
                Image.Plane plane = image.getPlanes()[0];
                String text = qr.decode(plane.getBuffer(), image.getWidth(), image.getHeight(), plane.getRowStride());
                if (text == null) return;
                nextFrame = Long.MAX_VALUE;
                main.post(() -> {
                    if (generation != id || isFinishing()) return;
                    setResult(RESULT_OK, new Intent().putExtra("qr", text));
                    closeCamera();
                    finish();
                });
            } catch (RuntimeException error) {
                main.post(() -> { if (generation == id) fail(FAILED); });
            }
        }
    }

    private void closeCamera() {
        generation++;
        opening = false;
        if (camera != null) {
            camera.close();
            camera = null;
        }
        if (reader != null) {
            // Avoid closing the Y plane while the decoder is reading it.
            reader.setOnImageAvailableListener(null, null);
            if (decoder != null && decoder.isAlive()) new Handler(decoder.getLooper()).post(reader::close);
            else reader.close();
            reader = null;
        }
        if (decoder != null) {
            decoder.quitSafely();
            decoder = null;
        }
    }

    private void fail(String reason) {
        setResult(RESULT_CANCELED, new Intent().putExtra("error", reason));
        closeCamera();
        finish();
    }
}
