package app.vibeanywhere.android;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.nio.ByteBuffer;
import java.util.Collections;

// Camera2 guarantees a pixel stride of one on the Y plane. Its rows can have
// padding and the final row need not contain the trailing padding bytes.
final class QrDecoder {
    private final QRCodeReader reader = new QRCodeReader();
    private byte[] pixels;

    String decode(ByteBuffer y, int width, int height, int stride) {
        int side = Math.min(width, height);
        if (side < 32 || side > 2048 || stride < width) return null;
        int offset = y.position() + (height - side) / 2 * stride + (width - side) / 2;
        if (offset + (side - 1L) * stride + side > y.limit()) return null;
        if (pixels == null || pixels.length != side * side) pixels = new byte[side * side];
        for (int i = 0; i < side; i++) {
            y.position(offset + i * stride);
            y.get(pixels, i * side, side);
        }
        PlanarYUVLuminanceSource source = new PlanarYUVLuminanceSource(
                pixels, side, side, 0, 0, side, side, false);
        try {
            String text = reader.decode(new BinaryBitmap(new HybridBinarizer(source)),
                    Collections.singletonMap(DecodeHintType.CHARACTER_SET, "UTF-8")).getText();
            return text.startsWith("VIBE-SSH-1:") || text.startsWith("VIBE-SSH-2:") ? text : null;
        } catch (ReaderException | RuntimeException unreadable) {
            return null;
        } finally {
            reader.reset();
        }
    }
}
