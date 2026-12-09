## Set the ylabel of the plot.
function ylabel (txt)
  if (nargin != 1 || ! ischar (txt))
    print_usage ();
  endif
  __mdfig__ ("set", "ylabel", txt);
  __mdfig__ ("emit");
endfunction
