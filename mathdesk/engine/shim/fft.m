## -*- texinfo -*-
## @deftypefn {} {@var{y} =} fft (@var{x})
## @deftypefnx {} {@var{y} =} fft (@var{x}, @var{n})
## @deftypefnx {} {@var{y} =} fft (@var{x}, @var{n}, @var{dim})
## Discrete Fourier transform, along the first non-singleton dimension unless
## @var{dim} is given. Math Desk's own implementation.
## @end deftypefn
function y = fft (x, n, dim)
  if (nargin < 1)
    print_usage ();
  endif
  if (nargin < 3)
    dim = find (size (x) != 1, 1);
    if (isempty (dim)) dim = 1; endif
  endif
  if (nargin < 2 || isempty (n))
    n = size (x, dim);
  endif
  y = __fftdim__ (x, n, dim, false);
endfunction
