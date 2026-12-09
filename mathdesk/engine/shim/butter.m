## -*- texinfo -*-
## @deftypefn {} {[@var{b}, @var{a}] =} butter (@var{n}, @var{Wn})
## @deftypefnx {} {[@var{b}, @var{a}] =} butter (@var{n}, @var{Wn}, @var{ftype})
## Butterworth digital filter of order @var{n}. @var{Wn} is the cut-off as a
## fraction of the Nyquist frequency (0 to 1); two values give a band.
## @var{ftype} is @qcode{"low"}, @qcode{"high"} or @qcode{"bandpass"}. Math
## Desk's own version of the signal package function.
## @end deftypefn
function [b, a] = butter (n, Wn, ftype)
  if (nargin < 2)
    print_usage ();
  endif
  if (! (isscalar (n) && n >= 1 && n == fix (n)))
    error ("butter: the order must be a whole number of 1 or more");
  endif
  Wn = Wn(:).';
  if (any (Wn <= 0 | Wn >= 1))
    error ("butter: the cut-off must be between 0 and 1 (fraction of Nyquist)");
  endif
  if (nargin < 3)
    if (numel (Wn) == 2) ftype = "bandpass"; else ftype = "low"; endif
  endif
  if (! any (strcmp (ftype, {"low", "high", "bandpass"})))
    error ("butter: '%s' is not a filter type Math Desk has yet; use low, high or bandpass", ftype);
  endif
  ## Analogue Butterworth prototype poles on the unit circle, left half plane.
  k = 1:n;
  p = exp (1i * pi * (2 * k + n - 1) / (2 * n)).';
  ## Pre-warp the cut-off for the bilinear transform with T = 2 (s = (z-1)/(z+1)).
  wa = tan (pi * Wn / 2);
  if (strcmp (ftype, "bandpass"))
    w1 = wa(1); w2 = wa(2);
    w0 = sqrt (w1 * w2); bw = w2 - w1;
    q = p * bw / 2;
    pa = [q + sqrt(q .^ 2 - w0 ^ 2); q - sqrt(q .^ 2 - w0 ^ 2)];
    pa = pa(:);
    za = [zeros(n, 1); zeros(n, 1)];   # zeros at s = 0 and s = infinity
    zd = [ones(n, 1); -ones(n, 1)];
    ref = exp (1i * pi * mean (Wn));
  else
    pa = p * wa;
    if (strcmp (ftype, "low"))
      zd = -ones (n, 1);
      ref = 1;
    else
      pa = wa ./ p;
      zd = ones (n, 1);
      ref = -1;
    endif
  endif
  ## Bilinear transform of the poles.
  pz = (1 + pa) ./ (1 - pa);
  a = real (poly (pz));
  b = real (poly (zd));
  ## Unit gain at the pass band: DC for low pass, Nyquist for high pass,
  ## the band centre for band pass.
  g = abs (polyval (a, ref)) / abs (polyval (b, ref));
  b = b * g;
endfunction
