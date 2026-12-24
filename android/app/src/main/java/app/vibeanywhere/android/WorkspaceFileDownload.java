package app.vibeanywhere.android;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;

/** Downloads to a seekable local file so an interrupted response can be resumed. */
final class WorkspaceFileDownload {
    private static final long[] RETRY_DELAYS = {600, 1400, 3000, 6000, 12000};

    enum Phase { DOWNLOADING, RECONNECTING, RESUMING, RESTARTING }

    interface Observer {
        void update(Phase phase, long received, long total);
    }

    static void receive(URL url, String cookie, File file, Observer observer)
            throws IOException, InterruptedException {
        try (RandomAccessFile output = new RandomAccessFile(file, "rw")) {
            long total = -1;
            String version = null;
            byte[] buffer = new byte[64 * 1024];
            for (int attempt = 0; ; attempt++) {
                long offset = version == null ? 0 : output.length();
                HttpURLConnection connection = null;
                try {
                    connection = (HttpURLConnection) url.openConnection(Proxy.NO_PROXY);
                    connection.setInstanceFollowRedirects(false);
                    connection.setConnectTimeout(8000);
                    connection.setReadTimeout(45000);
                    connection.setRequestProperty("Connection", "close");
                    connection.setRequestProperty("Cookie", cookie);
                    connection.setRequestProperty("Accept-Encoding", "identity");
                    if (offset > 0) {
                        connection.setRequestProperty("Range", "bytes=" + offset + "-");
                        connection.setRequestProperty("If-Range", version);
                    }
                    int status = connection.getResponseCode();
                    if (status == 408 || status == 429 || status >= 500)
                        throw new IOException("Download temporarily unavailable");
                    String disposition = connection.getHeaderField("Content-Disposition");
                    long length = connection.getContentLengthLong();
                    if (disposition == null || !disposition.startsWith("attachment;") || length < 0)
                        throw new InvalidDownload("Invalid download response");
                    String receivedVersion = connection.getHeaderField("ETag");
                    Phase phase;
                    if (status == HttpURLConnection.HTTP_OK) {
                        // A full response can represent a newer file or an older server.
                        phase = attempt == 0 ? Phase.DOWNLOADING : Phase.RESTARTING;
                        output.setLength(0);
                        offset = 0;
                        total = length;
                        version = receivedVersion;
                    } else if (status != HttpURLConnection.HTTP_PARTIAL || offset <= 0
                            || !version.equals(receivedVersion) || length != total - offset
                            || !("bytes " + offset + "-" + (total - 1) + "/" + total)
                                    .equals(connection.getHeaderField("Content-Range"))) {
                        throw new InvalidDownload("Invalid resume response");
                    } else {
                        phase = Phase.RESUMING;
                    }
                    output.seek(offset);
                    observer.update(phase, offset, total);
                    long lastUpdate = System.nanoTime();
                    try (InputStream input = connection.getInputStream()) {
                        while (offset < total) {
                            int count = input.read(buffer, 0, (int) Math.min(buffer.length, total - offset));
                            if (count < 0) throw new IOException("Incomplete download");
                            output.write(buffer, 0, count);
                            offset += count;
                            long now = System.nanoTime();
                            if (offset == total || now - lastUpdate >= 200_000_000L) {
                                observer.update(phase, offset, total);
                                lastUpdate = now;
                            }
                        }
                    }
                    return;
                } catch (IOException failure) {
                    if (failure instanceof InvalidDownload || attempt == RETRY_DELAYS.length) throw failure;
                    observer.update(Phase.RECONNECTING, output.length(), total);
                } finally {
                    if (connection != null) connection.disconnect();
                }
                Thread.sleep(RETRY_DELAYS[attempt]);
            }
        }
    }

    private static final class InvalidDownload extends IOException {
        InvalidDownload(String message) { super(message); }
    }
}
