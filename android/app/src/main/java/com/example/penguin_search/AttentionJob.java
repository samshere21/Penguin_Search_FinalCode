package com.example.penguin_search;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.os.Handler;
import android.os.Looper;
import android.util.JsonReader;

import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

public final class AttentionJob extends JobService {
    private final Handler main = new Handler(Looper.getMainLooper());
    private Run active;

    @Override public boolean onStartJob(JobParameters params) {
        AttentionNotifications.Session s = AttentionNotifications.session(this);
        if (s == null || !AttentionNotifications.enabled(this)) return false;
        Run run = new Run(params, s, AttentionNotifications.revision);
        active = run;
        new Thread(run, "penguin-attention").start();
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        Run run = active;
        active = null;
        if (run != null) run.stopped = true;
        return true;
    }

    private final class Run implements Runnable {
        final JobParameters params;
        final AttentionNotifications.Session session;
        final long revision;
        volatile boolean stopped;
        boolean unauthorized;
        int[] counts;

        Run(JobParameters params, AttentionNotifications.Session session, long revision) {
            this.params = params;
            this.session = session;
            this.revision = revision;
        }

        @Override public void run() {
            HttpURLConnection connection = null;
            try {
                if (stopped) return;
                connection = (HttpURLConnection)new URL(session.origin + "/api/me/attention").openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setUseCaches(false);
                connection.setConnectTimeout(8000);
                connection.setReadTimeout(8000);
                connection.setRequestProperty("Authorization", "Bearer " + session.token);
                connection.setRequestProperty("Accept", "application/json");
                int status = connection.getResponseCode();
                if (status == 200) {
                    try (JsonReader body = new JsonReader(new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8))) {
                        int messages = -1, reviews = -1, returns = -1;
                        body.beginObject();
                        while (!stopped && body.hasNext()) {
                            switch (body.nextName()) {
                                case "unreadMessages": messages = body.nextInt(); break;
                                case "pendingReviews": reviews = body.nextInt(); break;
                                case "pendingReturns": returns = body.nextInt(); break;
                                default: body.skipValue();
                            }
                        }
                        body.endObject();
                        if (messages >= 0 && reviews >= 0 && returns >= 0) counts = new int[]{messages, reviews, returns};
                    }
                } else if (status == 401) {
                    unauthorized = true;
                }
            } catch (Exception ignored) {
                // A later poll retries after network and temporary server failures.
            } finally {
                if (connection != null) connection.disconnect();
                main.post(this::finish);
            }
        }

        void finish() {
            if (stopped || active != this) return;
            active = null;
            try {
                if (unauthorized) {
                    AttentionNotifications.clearIfCurrent(AttentionJob.this, session.token);
                } else if (counts != null && revision == AttentionNotifications.revision) {
                    AttentionNotifications.onCounts(AttentionJob.this, session.token, counts[0], counts[1], counts[2]);
                }
            } finally {
                jobFinished(params, false);
            }
        }
    }
}
