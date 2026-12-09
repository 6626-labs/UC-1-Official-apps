## Lists the variables of the base workspace for the Variables panel.
## Lines start with the control character \001 so the page can pick them out.
function __mdvars__ ()
  evalin ("base", "__mdn__ = who;");
  names = evalin ("base", "__mdn__");
  evalin ("base", "clear __mdn__");
  for i = 1:numel (names)
    n = names{i};
    v = evalin ("base", n);
    d = strjoin (arrayfun (@(k) sprintf ("%d", k), size (v), "UniformOutput", false), ",");
    pv = "";
    try
      if ((isnumeric (v) || islogical (v)) && isreal (v))
        if (numel (v) == 1)
          pv = sprintf ("%.10g", double (v));
        elseif (numel (v) <= 6 && ndims (v) == 2)
          pv = mat2str (double (v), 5);
        endif
      elseif (isnumeric (v) && numel (v) == 1)
        pv = sprintf ("%.6g%+.6gi", real (v), imag (v));
      elseif (ischar (v) && rows (v) <= 1)
        pv = ["'" v(1:min (numel (v), 40)) "'"];
      endif
    catch
      pv = "";
    end_try_catch
    printf ("\001VAR\t%s\t%s\t%s\t%s\n", n, d, class (v), strrep (pv, "\n", " "));
  endfor
endfunction
