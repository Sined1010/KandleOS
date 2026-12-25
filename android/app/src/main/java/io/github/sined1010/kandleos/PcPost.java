package io.github.sined1010.kandleos;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Timer;
import java.util.TimerTask;

/** One sealed message to the PC (app and AnalysisWorker). Whoever sits at a saved address answers, so nothing it sends is trusted. */
final class PcPost {
    private PcPost() {}

    /** The answer, or null when it is not a plain 200 (a redirect is not followed). At most `max` bytes and 2 * timeoutMs in all. */
    static String send(String url, String body, int timeoutMs, int max) throws IOException {
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
        // The read timeout starts anew with every byte, in the headers too: past the deadline the connection is cut.
        boolean[] late = {false};
        Timer deadline = new Timer(true);
        deadline.schedule(new TimerTask() {
            @Override
            public void run() {
                late[0] = true;
                con.disconnect();
            }
        }, 2L * timeoutMs);
        try {
            con.setInstanceFollowRedirects(false);
            con.setConnectTimeout(timeoutMs);
            con.setReadTimeout(timeoutMs);
            con.setRequestMethod("POST");
            con.setDoOutput(true);
            con.setRequestProperty("Content-Type", "application/json");
            try (OutputStream out = con.getOutputStream()) {
                out.write(body.getBytes(StandardCharsets.UTF_8));
            }
            if (con.getResponseCode() != 200) return null;
            try (InputStream in = con.getInputStream()) {
                String answer = AlarmFetch.readAll(in, max);
                if (late[0]) throw new SocketTimeoutException("timeout");
                return answer;
            }
        } catch (IOException | RuntimeException e) {
            // Cut by the deadline: Java names that a closed socket, which would read as "wrong code".
            if (late[0]) throw new SocketTimeoutException("timeout");
            throw e;
        } finally {
            deadline.cancel();
            con.disconnect();
        }
    }
}
