## -*- texinfo -*-
## @deftypefn {} {@var{x} =} ifft (@var{y})
## @deftypefnx {} {@var{x} =} ifft (@var{y}, @var{n})
## @deftypefnx {} {@var{x} =} ifft (@var{y}, @var{n}, @var{dim})
## Inverse discrete Fourier transform. Math Desk's own implementation.
## @end deftypefn
function x = ifft (y, n, dim)
  if (nargin < 1)
    print_usage ();
  endif
  if (nargin < 3)
    dim = find (size (y) != 1, 1);
    if (isempty (dim)) dim = 1; endif
  endif
  if (nargin < 2 || isempty (n))
    n = size (y, dim);
  endif
  x = __fftdim__ (y, n, dim, true);
endfunction
