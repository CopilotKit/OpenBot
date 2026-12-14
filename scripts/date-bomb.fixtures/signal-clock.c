/*
 * Run by .github/actions/date-bomb and scripts/date-bomb.test.ts, under a moved clock: prints, in
 * milliseconds, the wall clock a SIGALRM handler read while the program waited in poll(), which
 * libfaketime wraps. That is how PostgreSQL's timeouts read the clock (statement_timeout,
 * idle_in_transaction_session_timeout: src/backend/utils/misc/timeout.c), so a handler that read the
 * real clock there let them never fire (scripts/date-bomb.ts, patchLibfaketime).
 */
#define _DEFAULT_SOURCE
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/time.h>
#include <time.h>

static volatile sig_atomic_t alarmed = 0;
static volatile long long seen = -1;

static void on_alarm(int signo)
{
  struct timespec now;
  (void)signo;
  /* clock_gettime is safe in a signal handler (signal-safety(7)). */
  clock_gettime(CLOCK_REALTIME, &now);
  seen = (long long)now.tv_sec * 1000 + now.tv_nsec / 1000000;
  alarmed = 1;
}

int main(void)
{
  struct sigaction action;
  struct itimerval timer;

  memset(&action, 0, sizeof action);
  action.sa_handler = on_alarm;
  if (sigaction(SIGALRM, &action, NULL) != 0)
    return 2;
  memset(&timer, 0, sizeof timer);
  timer.it_value.tv_usec = 100000;
  if (setitimer(ITIMER_REAL, &timer, NULL) != 0)
    return 2;
  /* Waits until the alarm interrupts the wait, as a PostgreSQL server process waits for its client. */
  poll(NULL, 0, 5000);
  if (!alarmed)
  {
    fprintf(stderr, "the alarm never came\n");
    return 1;
  }
  printf("%lld\n", seen);
  return 0;
}
