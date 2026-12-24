/*
 * Run by scripts/date-bomb.test.ts on a time-of-day leg, where libfaketime reads the leg's time file
 * on every clock call (FAKETIME_NO_CACHE): several threads read the wall clock at once, as a
 * runtime's threads do (Bun's event loop, its HTTP client, its garbage collector), and the program
 * fails if any read strayed from the others by more than an hour. libfaketime cleared the file's name
 * in a buffer shared by every thread on each read, so a thread could find it empty, read no file,
 * and take the real clock for a moment (scripts/date-bomb.ts, patchLibfaketime).
 */
#define _DEFAULT_SOURCE
#include <pthread.h>
#include <stdio.h>
#include <time.h>

#define THREADS 8
#define READS 50000

static long long lowest[THREADS];
static long long highest[THREADS];

static void *read_clock(void *slot)
{
  long index = (long)slot;
  long long low = -1, high = -1;
  for (int n = 0; n < READS; n++)
  {
    struct timespec now;
    clock_gettime(CLOCK_REALTIME, &now);
    long long ms = (long long)now.tv_sec * 1000 + now.tv_nsec / 1000000;
    if (low < 0 || ms < low) low = ms;
    if (ms > high) high = ms;
  }
  lowest[index] = low;
  highest[index] = high;
  return NULL;
}

int main(void)
{
  pthread_t threads[THREADS];
  for (long i = 0; i < THREADS; i++)
    if (pthread_create(&threads[i], NULL, read_clock, (void *)i) != 0)
      return 2;
  for (int i = 0; i < THREADS; i++)
    pthread_join(threads[i], NULL);
  long long low = lowest[0], high = highest[0];
  for (int i = 1; i < THREADS; i++)
  {
    if (lowest[i] < low) low = lowest[i];
    if (highest[i] > high) high = highest[i];
  }
  printf("lowest %lld highest %lld\n", low, high);
  if (high - low > 3600000)
  {
    fprintf(stderr, "a read strayed by %lld s from the others\n", (high - low) / 1000);
    return 1;
  }
  return 0;
}
